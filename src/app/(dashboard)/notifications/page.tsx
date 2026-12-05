'use client';

import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { createClient } from '@/lib/supabase/client';
import { useAuth } from '@/hooks/use-auth';
import type { Notification } from '@/types';
import {
  AlarmClock,
  Bell,
  Brain,
  CalendarClock,
  CheckCheck,
  Coins,
  Loader2,
  MessageSquare,
  PhoneCall,
  Send,
  ShieldAlert,
  Siren,
  UserPlus,
} from 'lucide-react';
import { formatDistanceToNow } from 'date-fns';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { toast } from 'sonner';
import { emitNotificationsChanged } from '@/lib/notifications/events';
import { WebPushSettings } from '@/components/pwa/web-push-settings';
import {
  formatCreditBalance,
  getAiCreditAlertThreshold,
} from '@/lib/notifications/credit-alert-types';
import { criticalLevelLabel } from '@/lib/notifications/critical-case-notification';
import { parseDuplicateBookingNotification } from '@/lib/notifications/duplicate-booking-notification';

// Keep every notification type mapped so additions fail the TypeScript check.
const TYPE_ICON: Record<Notification['type'], typeof Bell> = {
  conversation_assigned: UserPlus,
  conversation_transferred: Send,
  incoming_message: MessageSquare,
  negative_sentiment: Siren,
  call_follow_up: PhoneCall,
  nexo_memory_alert: Brain,
  task_reminder: AlarmClock,
  agendapro_unconfirmed_appointment: CalendarClock,
  ai_credit_balance_10: Coins,
  ai_credit_balance_5: Coins,
  critical_case: ShieldAlert,
  duplicate_booking_request: CalendarClock,
};

export default function NotificationsPage() {
  const router = useRouter();
  const locale = useLocale();
  const creditAlertCopy = useTranslations('AiCreditAlerts');
  const criticalCopy = useTranslations('CriticalCases');
  const duplicateCopy = useTranslations('BookingDuplicate');
  const { accountId } = useAuth();
  const [notifications, setNotifications] = useState<Notification[] | null>(
    null
  );
  const [error, setError] = useState<string | null>(null);
  const [markingAll, setMarkingAll] = useState(false);

  const load = useCallback(async () => {
    if (!accountId) return;
    const supabase = createClient();
    const { data, error: fetchErr } = await supabase
      .from('notifications')
      .select('*')
      .eq('account_id', accountId)
      .order('created_at', { ascending: false })
      .limit(100);
    if (fetchErr) {
      setError(fetchErr.message);
      return;
    }
    setNotifications((data ?? []) as Notification[]);
  }, [accountId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  // Realtime — new assignments appear without a refresh, and a
  // "mark all read" fired from another tab/device stays in sync here.
  useEffect(() => {
    const supabase = createClient();
    const channel = supabase
      .channel('notifications-page')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'notifications' },
        (payload) => {
          if (payload.eventType === 'INSERT') {
            const row = payload.new as Notification;
            setNotifications((prev) => {
              if (!prev) return [row];
              if (prev.some((n) => n.id === row.id)) return prev;
              return [row, ...prev];
            });
          } else if (payload.eventType === 'UPDATE') {
            const row = payload.new as Notification;
            setNotifications(
              (prev) =>
                prev?.map((n) => (n.id === row.id ? { ...n, ...row } : n)) ??
                prev
            );
          } else if (payload.eventType === 'DELETE') {
            const oldRow = payload.old as Partial<Notification>;
            setNotifications(
              (prev) => prev?.filter((n) => n.id !== oldRow.id) ?? prev
            );
          }
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, []);

  const markRead = useCallback(
    async (id: string) => {
      // Optimistic — the row is already visually "read" by the time the
      // request lands, so the UI doesn't wait on the round-trip.
      setNotifications(
        (prev) =>
          prev?.map((n) =>
            n.id === id && !n.read_at
              ? { ...n, read_at: new Date().toISOString() }
              : n
          ) ?? prev
      );
      const supabase = createClient();
      const { error: updateErr } = await supabase
        .from('notifications')
        .update({ read_at: new Date().toISOString() })
        .eq('id', id)
        .is('read_at', null);
      emitNotificationsChanged();
      if (updateErr) {
        toast.error('Failed to mark notification as read');
        load();
      }
    },
    [load]
  );

  const handleClick = useCallback(
    (n: Notification) => {
      if (!n.read_at) markRead(n.id);
      if (n.conversation_id) {
        router.push(`/inbox?c=${n.conversation_id}`);
      } else if (n.call_id) {
        router.push(`/call-transcriptions?call=${n.call_id}`);
      } else if (n.type === 'task_reminder') {
        router.push('/call-tasks');
      } else if (n.type === 'nexo_memory_alert') {
        router.push('/reports');
      } else if (n.type === 'agendapro_unconfirmed_appointment') {
        router.push('/agendapro');
      } else if (getAiCreditAlertThreshold(n.type) !== null) {
        router.push('/credits');
      }
    },
    [markRead, router]
  );

  const unreadIds =
    notifications?.filter((n) => !n.read_at).map((n) => n.id) ?? [];

  const markAllRead = useCallback(async () => {
    if (unreadIds.length === 0) return;
    setMarkingAll(true);
    const now = new Date().toISOString();
    setNotifications(
      (prev) =>
        prev?.map((n) => (n.read_at ? n : { ...n, read_at: now })) ?? prev
    );
    const supabase = createClient();
    const { error: updateErr } = await supabase
      .from('notifications')
      .update({ read_at: now })
      .is('read_at', null);
    setMarkingAll(false);
    emitNotificationsChanged();
    if (updateErr) {
      toast.error('Failed to mark all as read');
      load();
    }
  }, [unreadIds.length, load]);

  if (error) {
    return (
      <div className="flex h-64 flex-col items-center justify-center gap-2">
        <p className="text-destructive text-sm">{error}</p>
        <Button variant="outline" onClick={() => window.location.reload()}>
          Retry
        </Button>
      </div>
    );
  }

  if (notifications === null) {
    return (
      <div className="flex h-64 items-center justify-center">
        <Loader2 className="text-primary h-6 w-6 animate-spin" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-foreground text-2xl font-bold">Notifications</h1>
          <p className="text-muted-foreground mt-1 text-sm">
            Assignments, new WhatsApp messages and urgent sentiment alerts appear here.
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          disabled={unreadIds.length === 0 || markingAll}
          onClick={markAllRead}
        >
          {markingAll ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <CheckCheck className="h-4 w-4" />
          )}
          Mark all as read
        </Button>
      </div>

      <WebPushSettings />

      {notifications.length === 0 ? (
        <div className="border-border bg-muted/40 flex h-48 flex-col items-center justify-center rounded-xl border border-dashed">
          <div className="bg-primary/10 flex h-12 w-12 items-center justify-center rounded-xl">
            <Bell className="text-primary h-6 w-6" />
          </div>
          <p className="text-foreground mt-3 text-sm font-medium">
            No notifications yet
          </p>
          <p className="text-muted-foreground mt-1 text-xs">
            You&apos;ll see alerts here when someone assigns you a conversation,
            a customer sends a message, or a supervisor should intervene.
          </p>
        </div>
      ) : (
        <ul className="space-y-2">
          {notifications.map((n) => {
            const Icon = TYPE_ICON[n.type] ?? Bell;
            const isUnread = !n.read_at;
            const creditThreshold = getAiCreditAlertThreshold(n.type);
            const criticalLevel = n.type === 'critical_case' ? criticalLevelLabel(n.body) : null;
            const duplicateBooking = n.type === 'duplicate_booking_request'
              ? parseDuplicateBookingNotification(n.body)
              : null;
            const isCritical =
              n.type === 'negative_sentiment' || creditThreshold === 5 || criticalLevel !== null;
            const isWarning = creditThreshold === 10 || duplicateBooking !== null;
            const title =
              criticalLevel !== null
                ? criticalCopy('notificationTitle', { level: criticalLevel })
                : duplicateBooking
                  ? duplicateCopy('notificationTitle')
                : creditThreshold === null
                ? n.title
                : creditAlertCopy(
                    creditThreshold === 5 ? 'threshold5Title' : 'threshold10Title'
                  );
            const body =
              criticalLevel !== null
                ? criticalCopy('notificationBody')
                : duplicateBooking
                  ? duplicateCopy(
                      duplicateBooking.kind === 'different_scope' ? 'differentScopeBody' : 'sameRequestBody',
                      {
                        title: duplicateBooking.title || duplicateCopy('unknownTitle'),
                        line: duplicateBooking.line_label || duplicateCopy('unknownLine'),
                        matchedLine: duplicateBooking.matched_line_label || duplicateCopy('unknownLine'),
                      },
                    )
                : creditThreshold === null
                ? n.body
                : creditAlertCopy(
                    creditThreshold === 5 ? 'threshold5Body' : 'threshold10Body',
                    {
                      credits:
                        formatCreditBalance(n.body, locale) ?? n.body ?? '',
                    }
                  );
            return (
              <li key={n.id}>
                <button
                  type="button"
                  onClick={() => handleClick(n)}
                  className={cn(
                    'flex w-full items-start gap-3 rounded-xl border p-4 text-left transition-colors',
                    isCritical && isUnread
                      ? 'border-destructive/60 bg-destructive/10 hover:border-destructive'
                      : isCritical
                        ? 'border-destructive/30 bg-destructive/5 hover:border-destructive/60'
                      : isWarning && isUnread
                      ? 'border-amber-500/50 bg-amber-500/10 hover:border-amber-500/70'
                      : isUnread
                      ? 'border-primary/30 bg-primary/5 hover:border-primary/50'
                      : 'border-border bg-card hover:border-border/70'
                  )}
                >
                  <div
                    className={cn(
                      'flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-lg',
                      isCritical
                        ? 'bg-destructive/15'
                        : isWarning
                          ? 'bg-amber-500/15'
                          : isUnread
                            ? 'bg-primary/15'
                            : 'bg-muted'
                    )}
                    aria-hidden
                  >
                    <Icon
                      className={cn(
                        'h-5 w-5',
                        isCritical
                          ? 'text-destructive'
                          : isWarning
                            ? 'text-amber-700 dark:text-amber-300'
                            : isUnread
                              ? 'text-primary'
                              : 'text-muted-foreground'
                      )}
                    />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span
                        className={cn(
                          'truncate text-sm font-semibold',
                          isCritical
                            ? 'text-destructive'
                            : isWarning
                              ? 'text-amber-700 dark:text-amber-300'
                              : isUnread
                                ? 'text-foreground'
                                : 'text-muted-foreground'
                        )}
                      >
                        {title}
                      </span>
                      {isUnread && (
                        <span
                          aria-label="Unread"
                          className={cn(
                            'h-2 w-2 flex-shrink-0 rounded-full',
                            isCritical
                              ? 'bg-destructive'
                              : isWarning
                                ? 'bg-amber-500'
                                : 'bg-primary'
                          )}
                        />
                      )}
                    </div>
                    {body && (
                      <p className="text-muted-foreground mt-0.5 truncate text-xs">
                        {body}
                      </p>
                    )}
                    <p className="text-muted-foreground/70 mt-1 text-[11px]">
                      {formatDistanceToNow(new Date(n.created_at), {
                        addSuffix: true,
                      })}
                    </p>
                  </div>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
