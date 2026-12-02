"""Run only against an isolated local Supabase CLI database container."""

import argparse
import queue
import re
import subprocess
import threading
import time
import uuid


def docker_psql(container, sql):
    return subprocess.run(
        ["docker", "exec", "-i", container, "psql", "-X", "-qAt",
         "-v", "ON_ERROR_STOP=1", "-U", "postgres", "-d", "postgres"],
        input=sql, text=True, capture_output=True, check=True, timeout=15,
    ).stdout.strip()


class Connection:
    def __init__(self, container, application):
        self.process = subprocess.Popen(
            ["docker", "exec", "-i", "-e", f"PGAPPNAME={application}", container,
             "psql", "-X", "-qAt", "-v", "ON_ERROR_STOP=1",
             "-U", "postgres", "-d", "postgres"],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
            text=True, bufsize=1,
        )
        self.output = queue.Queue()
        threading.Thread(target=self._read, daemon=True).start()

    def _read(self):
        for line in self.process.stdout:
            self.output.put(line.rstrip())
        self.output.put(None)

    def send(self, sql, marker):
        self.process.stdin.write(f"{sql}\n\\echo {marker}\n")
        self.process.stdin.flush()

    def wait(self, marker):
        lines = []
        deadline = time.monotonic() + 10
        while True:
            try:
                line = self.output.get(timeout=max(0.01, deadline - time.monotonic()))
            except queue.Empty as exc:
                raise RuntimeError(f"Timed out waiting for {marker}: {lines}") from exc
            if line is None:
                raise RuntimeError(f"Connection exited before {marker}: {lines}")
            if line == marker:
                return
            lines.append(line)

    def close(self):
        if self.process.poll() is None:
            self.process.stdin.close()
            try:
                self.process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                self.process.terminate()
                self.process.wait(timeout=5)


def wait_for_lock(container, application):
    deadline = time.monotonic() + 10
    while time.monotonic() < deadline:
        waiting = docker_psql(container, f"""
          SELECT count(*) FROM pg_stat_activity
          WHERE application_name = '{application}' AND wait_event_type = 'Lock'
            AND cardinality(pg_blocking_pids(pid)) > 0;
        """)
        if waiting == "1":
            return
        time.sleep(0.1)
    raise RuntimeError(f"{application}: did not wait for a lock")


def run_case(container, scope, account, owner, operator, request):
    application = f"support_concurrency_{scope}_{uuid.uuid4().hex[:12]}"
    a = Connection(container, application)
    b = Connection(container, application + "_revoke")
    try:
        table = "tenant_destructive_requests" if scope == "destructive" else "tenant_support_requests"
        b.send(f"""
          BEGIN;
          SET LOCAL ROLE authenticated;
          SELECT set_config('request.jwt.claim.sub', '{owner}', true);
          RESET ROLE;
          SELECT id FROM public.{table} WHERE id = '{request}' FOR UPDATE;
          SET LOCAL ROLE authenticated;
        """, "REQUEST_LOCKED")
        b.wait("REQUEST_LOCKED")

        if scope == "full":
            opening = f"public.open_full_support_session('{account}', '{operator}', '{request}', 'Concurrency test', 5)"
        elif scope == "destructive":
            opening = f"public.execute_tenant_destructive_action('{account}', '{operator}', 'operator@example.invalid', 'wipe_data', NULL, '{request}', NULL)"
        else:
            opening = f"public.create_authorized_support_session('{account}', '{operator}', 'operator@example.invalid', 'Concurrency test', 5)"
        a.send(f"""
          BEGIN;
          SET LOCAL ROLE service_role;
          DO $test$
          BEGIN
            BEGIN
              PERFORM {opening};
              RAISE EXCEPTION 'Revoked authorization opened a session';
            EXCEPTION WHEN insufficient_privilege THEN NULL;
            END;
          END
          $test$;
          COMMIT;
        """, "OPEN_REJECTED")

        wait_for_lock(container, application)
        revocation = (f"public.decide_tenant_destructive_request('{request}', 'revoke')"
                      if scope == "destructive" else
                      f"public.revoke_tenant_support_request('{request}')")
        b.send(f"SELECT {revocation}; COMMIT;", "REVOKED")
        b.wait("REVOKED")
        a.wait("OPEN_REJECTED")
        print(f"{scope}: revocation committed and concurrent opening was rejected")
    finally:
        a.close()
        b.close()


def test_parallel_openings(container, account, operator):
    application = f"support_open_{uuid.uuid4().hex}"
    a = Connection(container, application + "_first")
    b = Connection(container, application)
    try:
        opening = f"public.open_full_support_session('{account}', '{operator}', NULL, 'Initial setup', 60)"
        a.send(f"BEGIN; SET LOCAL ROLE service_role; SELECT {opening};", "FIRST_OPEN")
        a.wait("FIRST_OPEN")
        b.send(f"BEGIN; SET LOCAL ROLE service_role; SELECT {opening}; COMMIT;", "SECOND_OPEN")
        wait_for_lock(container, application)
        a.send("COMMIT;", "FIRST_COMMITTED")
        a.wait("FIRST_COMMITTED")
        b.wait("SECOND_OPEN")
        count = docker_psql(container, f"""
          SELECT count(*) FROM public.platform_full_support_sessions
          WHERE account_id = '{account}' AND operator_user_id = '{operator}' AND closed_at IS NULL;
        """)
        if count != "1":
            raise RuntimeError(f"Expected one open full support session, found {count}")
        print("full: concurrent openings leave exactly one open session")
    finally:
        a.close()
        b.close()


def test_expiry_while_locked(container, scope, account, operator):
    request = str(uuid.uuid4())
    application = f"support_expiry_{scope}_{uuid.uuid4().hex[:12]}"
    a = Connection(container, application)
    b = Connection(container, application + "_lock")
    try:
        if scope == "destructive":
            table = "tenant_destructive_requests"
            columns = "action, reason"
            values = "'wipe_data', 'Expiring confirmation'"
            operation = f"public.execute_tenant_destructive_action('{account}', '{operator}', 'operator@example.invalid', 'wipe_data', NULL, '{request}', NULL)"
        else:
            table = "tenant_support_requests"
            columns = "access_scope, reason"
            values = f"'{scope}', 'Expiring authorization'"
            operation = (f"public.open_full_support_session('{account}', '{operator}', '{request}', 'Support', 5)"
                         if scope == "full" else
                         f"public.create_authorized_support_session('{account}', '{operator}', 'operator@example.invalid', 'Support', 5)")
        docker_psql(container, f"""
          INSERT INTO public.{table}
            (id, account_id, operator_user_id, {columns}, status, decided_at, expires_at)
            VALUES ('{request}', '{account}', '{operator}', {values},
              'approved', clock_timestamp(), clock_timestamp() + interval '3 seconds');
        """)
        b.send(f"BEGIN; SELECT id FROM public.{table} WHERE id = '{request}' FOR UPDATE;", "LOCKED")
        b.wait("LOCKED")
        a.send(f"""
          BEGIN; SET LOCAL ROLE service_role;
          DO $test$
          BEGIN
            BEGIN
              PERFORM {operation};
              RAISE EXCEPTION 'Expired authorization accepted after waiting';
            EXCEPTION WHEN insufficient_privilege THEN NULL;
            END;
          END
          $test$;
          COMMIT;
        """, "EXPIRED_REJECTED")
        wait_for_lock(container, application)
        time.sleep(3.2)
        b.send("COMMIT;", "UNLOCKED")
        b.wait("UNLOCKED")
        a.wait("EXPIRED_REJECTED")
        print(f"{scope}: approval expiring while locked was rejected")
    finally:
        a.close()
        b.close()


def test_delivery_invalidates_session(container, account, operator):
    application = f"support_delivery_{uuid.uuid4().hex}"
    a = Connection(container, application + "_open")
    b = Connection(container, application)
    try:
        a.send(f"""
          BEGIN; SET LOCAL ROLE service_role;
          SELECT public.open_full_support_session('{account}', '{operator}', NULL, 'Initial setup', 60);
        """, "SESSION_OPENED")
        a.wait("SESSION_OPENED")
        b.send(f"""
          BEGIN; SET LOCAL ROLE service_role;
          SELECT public.set_tenant_support_lifecycle('{account}', '{operator}', 'delivered');
          COMMIT;
        """, "DELIVERED")
        wait_for_lock(container, application)
        a.send("COMMIT;", "SESSION_COMMITTED")
        a.wait("SESSION_COMMITTED")
        b.wait("DELIVERED")
        count = docker_psql(container, f"""
          SELECT count(*)
          FROM public.platform_full_support_sessions s
          CROSS JOIN LATERAL public.get_full_support_session(s.id, s.account_id, s.operator_user_id) valid
          WHERE s.account_id = '{account}' AND s.operator_user_id = '{operator}';
        """)
        if count != "0":
            raise RuntimeError("Setup session remained valid after delivery")
        print("full: concurrent delivery invalidates setup sessions")
    finally:
        a.close()
        b.close()


def test_contact_changed_while_locked(container, account, owner, operator):
    contact = str(uuid.uuid4())
    application = f"contact_confirmation_{uuid.uuid4().hex[:12]}"
    a = Connection(container, application)
    b = Connection(container, application + "_edit")
    try:
        docker_psql(container, f"""
          INSERT INTO public.contacts (id, account_id, user_id, name, phone, deleted_at)
          VALUES ('{contact}', '{account}', '{owner}', 'Original', '5550101', clock_timestamp());
        """)
        request = docker_psql(container, f"""
          SELECT public.create_tenant_destructive_request(
            '{account}', '{operator}', 'delete_contact', '{contact}', 'Contact removal');
        """)
        b.send(f"BEGIN; UPDATE public.contacts SET name = 'Changed' WHERE id = '{contact}';", "CONTACT_LOCKED")
        b.wait("CONTACT_LOCKED")
        a.send(f"""
          BEGIN; SET LOCAL ROLE authenticated;
          SELECT set_config('request.jwt.claim.sub', '{owner}', true);
          DO $test$
          BEGIN
            BEGIN
              PERFORM public.decide_tenant_destructive_request('{request}', 'approve', now() + interval '1 hour');
              RAISE EXCEPTION 'Changed contact approved';
            EXCEPTION WHEN invalid_parameter_value THEN NULL;
            END;
          END $test$;
          COMMIT;
        """, "APPROVAL_REJECTED")
        wait_for_lock(container, application)
        b.send("COMMIT;", "EDIT_COMMITTED")
        b.wait("EDIT_COMMITTED")
        a.wait("APPROVAL_REJECTED")

        docker_psql(container, f"""
          BEGIN; SET LOCAL ROLE authenticated;
          SELECT set_config('request.jwt.claim.sub', '{owner}', true);
          SELECT public.decide_tenant_destructive_request('{request}', 'reject');
          COMMIT;
        """)
        request = docker_psql(container, f"""
          SELECT public.create_tenant_destructive_request(
            '{account}', '{operator}', 'delete_contact', '{contact}', 'Contact removal');
        """)
        docker_psql(container, f"""
          BEGIN; SET LOCAL ROLE authenticated;
          SELECT set_config('request.jwt.claim.sub', '{owner}', true);
          SELECT public.decide_tenant_destructive_request('{request}', 'approve', now() + interval '1 hour');
          COMMIT;
        """)
        b.send(f"BEGIN; UPDATE public.contacts SET phone = '5550102' WHERE id = '{contact}';", "CONTACT_LOCKED_AGAIN")
        b.wait("CONTACT_LOCKED_AGAIN")
        a.send(f"""
          BEGIN; SET LOCAL ROLE service_role;
          DO $test$
          BEGIN
            BEGIN
              PERFORM public.execute_tenant_destructive_action(
                '{account}', '{operator}', 'operator@example.invalid', 'delete_contact', '{contact}', '{request}', NULL);
              RAISE EXCEPTION 'Changed contact deleted';
            EXCEPTION WHEN insufficient_privilege THEN NULL;
            END;
          END $test$;
          COMMIT;
        """, "DELETE_REJECTED")
        wait_for_lock(container, application)
        b.send("COMMIT;", "SECOND_EDIT_COMMITTED")
        b.wait("SECOND_EDIT_COMMITTED")
        a.wait("DELETE_REJECTED")
        result = docker_psql(container, f"""
          SELECT status || ':' || EXISTS(SELECT 1 FROM public.contacts WHERE id = '{contact}')::text
          FROM public.tenant_destructive_requests WHERE id = '{request}';
        """)
        if result != "approved:true":
            raise RuntimeError(f"Failed deletion changed approval or contact: {result}")
        print("destructive: concurrent contact changes prevent approval and deletion without consuming confirmation")
    finally:
        a.close()
        b.close()


def test_full_decision_expiry_while_locked(container, account, owner, operator):
    application = f"full_decision_expiry_{uuid.uuid4().hex[:12]}"
    request = str(uuid.uuid4())
    a = Connection(container, application)
    b = Connection(container, application + "_lock")
    try:
        docker_psql(container, f"""
          INSERT INTO public.tenant_support_requests
            (id, account_id, operator_user_id, reason, access_scope)
          VALUES ('{request}', '{account}', '{operator}', 'Consent expiry test', 'full');
        """)
        b.send(f"BEGIN; SELECT id FROM public.tenant_support_requests WHERE id = '{request}' FOR UPDATE;", "LOCKED")
        b.wait("LOCKED")
        a.send(f"""
          BEGIN; SET LOCAL ROLE authenticated;
          SELECT set_config('request.jwt.claim.sub', '{owner}', true);
          DO $test$
          DECLARE expiry timestamptz := clock_timestamp() + interval '3 seconds';
          BEGIN
            BEGIN
              PERFORM public.decide_full_support_request('{request}', true, expiry);
              RAISE EXCEPTION 'Expired consent was approved after waiting';
            EXCEPTION WHEN invalid_parameter_value THEN NULL;
            END;
          END $test$;
          COMMIT;
        """, "EXPIRED_REJECTED")
        wait_for_lock(container, application)
        time.sleep(3.2)
        b.send("COMMIT;", "UNLOCKED")
        b.wait("UNLOCKED")
        a.wait("EXPIRED_REJECTED")
        result = docker_psql(container, f"""
          SELECT status || ':' || (decided_at IS NULL)::text || ':' || (expires_at IS NULL)::text
          FROM public.tenant_support_requests WHERE id = '{request}';
        """)
        if result != "pending:true:true":
            raise RuntimeError(f"Expired full decision changed request: {result}")
        print("full: consent expiration is rechecked after waiting for the request lock")
    finally:
        a.close()
        b.close()


def test_competing_full_decisions(container, account, owner, operator):
    application = f"full_decision_race_{uuid.uuid4().hex[:12]}"
    request = str(uuid.uuid4())
    a = Connection(container, application + "_first")
    b = Connection(container, application)
    try:
        docker_psql(container, f"""
          INSERT INTO public.tenant_support_requests
            (id, account_id, operator_user_id, reason, access_scope)
          VALUES ('{request}', '{account}', '{operator}', 'Consent race test', 'full');
        """)
        a.send(f"""
          BEGIN; SET LOCAL ROLE authenticated;
          SELECT set_config('request.jwt.claim.sub', '{owner}', true);
          SELECT public.decide_full_support_request('{request}', true, clock_timestamp() + interval '1 hour');
        """, "FIRST_DECISION")
        a.wait("FIRST_DECISION")
        b.send(f"""
          BEGIN; SET LOCAL ROLE authenticated;
          SELECT set_config('request.jwt.claim.sub', '{owner}', true);
          DO $test$
          BEGIN
            BEGIN
              PERFORM public.decide_full_support_request('{request}', false, NULL);
              RAISE EXCEPTION 'Competing decision accepted';
            EXCEPTION WHEN invalid_parameter_value THEN NULL;
            END;
          END $test$;
          COMMIT;
        """, "SECOND_REJECTED")
        wait_for_lock(container, application)
        a.send("COMMIT;", "FIRST_COMMITTED")
        a.wait("FIRST_COMMITTED")
        b.wait("SECOND_REJECTED")
        result = docker_psql(container, f"""
          SELECT r.status || ':' || count(a.id)::text
          FROM public.tenant_support_requests r
          LEFT JOIN public.platform_commercial_audit a ON a.details->>'request_id' = r.id::text
            AND a.action IN ('tenant_support_approved', 'tenant_support_rejected')
          WHERE r.id = '{request}' GROUP BY r.status;
        """)
        if result != "approved:1":
            raise RuntimeError(f"Competing full decisions changed audit or status: {result}")
        print("full: competing decisions leave one approved decision and one audit event")
    finally:
        a.close()
        b.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--isolated-container", required=True,
                        help="Disposable local Supabase CLI database container")
    args = parser.parse_args()
    container = args.isolated_container
    if not re.fullmatch(r"supabase_db_[0-9a-f-]{36}", container):
        parser.error("Expected an isolated local Supabase CLI container with a UUID project ID")

    owner, operator, account, summary, full, destructive = (str(uuid.uuid4()) for _ in range(6))
    try:
        docker_psql(container, f"""
          BEGIN;
          INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
            ('{owner}', '{owner}@example.invalid', '{{"platform_provisioned":true}}'),
            ('{operator}', '{operator}@example.invalid', '{{"platform_provisioned":true}}');
          INSERT INTO public.accounts (id, name, owner_user_id)
            VALUES ('{account}', 'Concurrency test', '{owner}');
          INSERT INTO public.account_subscriptions (account_id, seat_limit) VALUES ('{account}', 1);
          INSERT INTO public.profiles (user_id, full_name, email, account_id, account_role)
            VALUES ('{owner}', 'Owner', '{owner}@example.invalid', '{account}', 'owner');
          INSERT INTO public.tenant_support_lifecycle (account_id, state)
            VALUES ('{account}', 'delivered');
          INSERT INTO public.tenant_support_requests
            (id, account_id, operator_user_id, reason, status, decided_at, expires_at, access_scope)
            VALUES
            ('{summary}', '{account}', '{operator}', 'Summary', 'approved', now(), now() + interval '1 hour', 'summary'),
            ('{full}', '{account}', '{operator}', 'Full', 'approved', now(), now() + interval '1 hour', 'full');
          INSERT INTO public.tenant_destructive_requests
            (id, account_id, operator_user_id, action, reason, status, decided_at, expires_at)
            VALUES ('{destructive}', '{account}', '{operator}', 'wipe_data', 'Wipe',
              'approved', now(), now() + interval '1 hour');
          COMMIT;
        """)
        run_case(container, "summary", account, owner, operator, summary)
        run_case(container, "full", account, owner, operator, full)
        run_case(container, "destructive", account, owner, operator, destructive)
        for scope in ("summary", "full", "destructive"):
            test_expiry_while_locked(container, scope, account, operator)
        test_full_decision_expiry_while_locked(container, account, owner, operator)
        test_competing_full_decisions(container, account, owner, operator)
        test_contact_changed_while_locked(container, account, owner, operator)
        docker_psql(container, f"""
          UPDATE public.tenant_support_lifecycle SET state = 'setup', updated_at = clock_timestamp()
            WHERE account_id = '{account}';
        """)
        test_parallel_openings(container, account, operator)
        test_delivery_invalidates_session(container, account, operator)
    finally:
        docker_psql(container, f"""
          BEGIN;
          DELETE FROM public.platform_commercial_audit
            WHERE account_id = '{account}' OR actor_user_id IN ('{owner}', '{operator}');
          DELETE FROM public.accounts WHERE id = '{account}';
          DELETE FROM auth.users WHERE id IN ('{owner}', '{operator}');
          COMMIT;
        """)


if __name__ == "__main__":
    main()
