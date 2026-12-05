'use client';

import { useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { createClient } from '@/lib/supabase/client';
import { useAuth } from '@/hooks/use-auth';
import { emitNotificationsChanged } from '@/lib/notifications/events';
import { showDesktopMessageAlert } from '@/lib/notifications/desktop-alert';
import { useLocale, useTranslations } from 'next-intl';
import type { Notification } from '@/types';
import {
  formatCreditBalance,
  getAiCreditAlertThreshold,
} from '@/lib/notifications/credit-alert-types';
import { criticalLevelLabel } from '@/lib/notifications/critical-case-notification';
import {
  duplicateBookingNotificationConversationId,
  parseDuplicateBookingNotification,
} from '@/lib/notifications/duplicate-booking-notification';

/** Global listener for notification rows addressed to the signed-in user. */
export function IncomingMessageAlert() {
  const router = useRouter();
  const { user } = useAuth();
  const pushCopy = useTranslations('Pwa');
  const locale = useLocale();
  const creditAlertCopy = useTranslations('AiCreditAlerts');
  const criticalCopy = useTranslations('CriticalCases');
  const duplicateCopy = useTranslations('BookingDuplicate');
  const audioContextRef = useRef<AudioContext | null>(null);

  useEffect(() => {
    if (!user) return;

    const supabase = createClient();
    const getAudioContext = () => {
      const AudioContextClass = window.AudioContext;
      if (!AudioContextClass) return null;

      const context = audioContextRef.current ?? new AudioContextClass();
      audioContextRef.current = context;
      return context;
    };

    // Chrome only permits audible Web Audio after a user gesture. Creating
    // and resuming the context here means a later Realtime callback can play
    // immediately instead of being silently blocked by autoplay protection.
    const unlockAudio = () => {
      const context = getAudioContext();
      if (context?.state === 'suspended') {
        void context.resume().catch(() => undefined);
      }
    };
    document.addEventListener('pointerdown', unlockAudio, { once: true });
    document.addEventListener('keydown', unlockAudio, { once: true });

    const playAlert = (kind: Notification['type']) => {
      try {
        const context = getAudioContext();
        if (!context) return;
        if (context.state === 'suspended') {
          void context.resume().catch(() => undefined);
        }
        const playTone = (frequency: number, startAt: number, duration = 0.42, volume = 0.24) => {
          const oscillator = context.createOscillator();
          const gain = context.createGain();
          const endAt = startAt + duration;

          oscillator.type = 'sine';
          oscillator.frequency.setValueAtTime(frequency, startAt);
          gain.gain.setValueAtTime(0.0001, startAt);
          gain.gain.exponentialRampToValueAtTime(volume, startAt + 0.03);
          gain.gain.exponentialRampToValueAtTime(0.0001, endAt);
          oscillator.connect(gain);
          gain.connect(context.destination);
          oscillator.start(startAt);
          oscillator.stop(endAt + 0.01);
        };

        if (kind === 'negative_sentiment' || kind === 'critical_case' || kind === 'duplicate_booking_request') {
          // A three-pulse alarm is intentionally unlike the two-note message
          // chime, so a supervisor can recognise an escalation by ear.
          playTone(660, context.currentTime, 0.22, 0.34);
          playTone(660, context.currentTime + 0.31, 0.22, 0.34);
          playTone(880, context.currentTime + 0.62, 0.35, 0.36);
          return;
        }

        if (kind === 'conversation_assigned') {
          // Descending pair: "this is now yours", distinct from an inbound
          // message so an agent knows without looking.
          playTone(1047, context.currentTime, 0.24, 0.3);
          playTone(784, context.currentTime + 0.26, 0.34, 0.3);
          return;
        }

        if (kind === 'conversation_transferred') {
          // Short single note: a confirmation, not a demand for attention.
          playTone(880, context.currentTime, 0.18, 0.2);
          return;
        }

        // Two clear ascending notes are easier to notice than a short beep,
        // without requiring an audio file or producing a harsh alert.
        playTone(784, context.currentTime);
        playTone(1047, context.currentTime + 0.48);
      } catch {
        // Browsers can block audio until the user has interacted with the page.
      }
    };

    // Realtime is the fast path, but a browser can briefly lose its socket
    // after sleep, a network change, or a token refresh. Keep a small
    // notification inbox poll as a safety net so an incoming WhatsApp message
    // never becomes silent just because that single INSERT was missed.
    const observedNotificationIds = new Set<string>();
    let hydrated = false;

    const showNotification = (notification: Notification) => {
      if (observedNotificationIds.has(notification.id)) return;
      observedNotificationIds.add(notification.id);
      emitNotificationsChanged();

      if (
        notification.type !== 'incoming_message' &&
        notification.type !== 'negative_sentiment' &&
        notification.type !== 'call_follow_up' &&
        notification.type !== 'nexo_memory_alert' &&
        notification.type !== 'task_reminder' &&
        notification.type !== 'conversation_assigned' &&
        notification.type !== 'conversation_transferred' &&
        notification.type !== 'agendapro_unconfirmed_appointment' &&
        notification.type !== 'critical_case' &&
        notification.type !== 'duplicate_booking_request' &&
        getAiCreditAlertThreshold(notification.type) === null
      ) {
        return;
      }

      // This notification reached the browser, so it is a dependable
      // recovery signal when Inbox's independent Realtime subscription
      // misses a messages/conversations event during a reconnect.
      if (notification.type === 'incoming_message') {
        window.dispatchEvent(
          new CustomEvent('nexoomni:inbox-incoming', {
            detail: { conversationId: notification.conversation_id ?? null },
          }),
        );
        if (notification.conversation_id) {
          const conversationId = notification.conversation_id;
          void (async () => {
            // Same policy as web push: the assignee, or everyone while the
            // conversation is still unassigned (typical for new FB/IG DMs).
            const { data, error } = await supabase.from('conversations')
              .select('id, assigned_agent_id').eq('id', conversationId).maybeSingle();
            if (error) throw error;
            if (!data || (data.assigned_agent_id && data.assigned_agent_id !== user.id)) return;
            await showDesktopMessageAlert({
              id: notification.id, conversationId,
              title: pushCopy('pushNotificationTitle'),
              body: pushCopy('pushNotificationBody'),
            });
          })().catch((error: unknown) => {
            console.error('[pwa] Could not show desktop system notification:', error);
          });
        }
      }

      playAlert(notification.type);
      const creditThreshold = getAiCreditAlertThreshold(notification.type);
      const isCriticalCase = notification.type === 'critical_case';
      const duplicateBooking = notification.type === 'duplicate_booking_request'
        ? parseDuplicateBookingNotification(notification.body)
        : null;
      const duplicateConversationId = duplicateBooking
        ? duplicateBookingNotificationConversationId(duplicateBooking)
        : null;
      if (duplicateBooking && duplicateConversationId) {
        void showDesktopMessageAlert({
          id: notification.id,
          conversationId: duplicateConversationId,
          title: duplicateCopy('notificationTitle'),
          body: duplicateCopy(
            duplicateBooking.kind === 'different_scope' ? 'differentScopeBody' : 'sameRequestBody',
            {
              title: duplicateBooking.title || duplicateCopy('unknownTitle'),
              line: duplicateBooking.line_label || duplicateCopy('unknownLine'),
              matchedLine: duplicateBooking.matched_line_label || duplicateCopy('unknownLine'),
            },
          ),
        }).catch((error: unknown) => {
          console.error('[pwa] Could not show duplicate booking alert:', error);
        });
      }
      const notify = notification.type === 'negative_sentiment' ||
        isCriticalCase ||
        creditThreshold === 5
        ? toast.error
        : creditThreshold === 10 || notification.type === 'call_follow_up' || notification.type === 'nexo_memory_alert' || notification.type === 'task_reminder' || notification.type === 'agendapro_unconfirmed_appointment' || notification.type === 'duplicate_booking_request'
          ? toast.warning
          : notification.type === 'conversation_assigned'
            ? toast.info
            : notification.type === 'conversation_transferred'
              ? toast.success
              : toast;
      const title = isCriticalCase
        ? criticalCopy('notificationTitle', { level: criticalLevelLabel(notification.body) })
        : duplicateBooking
          ? duplicateCopy('notificationTitle')
        : creditThreshold === null
          ? notification.title
          : creditAlertCopy(
              creditThreshold === 5
                ? 'threshold5Title'
                : 'threshold10Title'
              );
      const description = isCriticalCase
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
            ? notification.body
            : creditAlertCopy(
                creditThreshold === 5
                  ? 'threshold5Body'
                  : 'threshold10Body',
                {
                  credits:
                    formatCreditBalance(notification.body, locale) ??
                    notification.body ??
                    '',
                }
              );
      const action = notification.conversation_id
        ? {
              label: 'Abrir chat',
              onClick: () => router.push(`/inbox?c=${notification.conversation_id}`),
            }
        : notification.call_id
            ? {
                label: 'Ver llamada',
                onClick: () =>
                  router.push(`/call-transcriptions?call=${notification.call_id}`),
              }
            : notification.type === 'task_reminder'
              ? { label: 'Ver seguimientos', onClick: () => router.push('/call-tasks') }
              : notification.type === 'nexo_memory_alert'
                ? { label: 'Ver reportes', onClick: () => router.push('/reports') }
                : notification.type === 'agendapro_unconfirmed_appointment'
                  ? { label: 'Ver AgendaPro', onClick: () => router.push('/agendapro') }
                  : creditThreshold !== null
                    ? {
                        label: creditAlertCopy('viewBalance'),
                        onClick: () => router.push('/credits'),
                      }
                    : undefined;
      notify(title, { description, action });

    };

    const refreshMissedNotifications = async () => {
      const { data, error } = await supabase
        .from('notifications')
        .select('*')
        .eq('user_id', user.id)
        .order('created_at', { ascending: false })
        .limit(25);

      if (error || !data) return;

      // Seed existing records without replaying old alerts at login. Every
      // later record that wasn't delivered by Realtime is announced once.
      if (!hydrated) {
        data.forEach((row) => observedNotificationIds.add(row.id));
        hydrated = true;
        return;
      }
      data.slice().reverse().forEach((row) => showNotification(row as Notification));
    };

    void refreshMissedNotifications();
    const notificationPoll = window.setInterval(() => {
      void refreshMissedNotifications();
    }, 10_000);
    const rehydrateOnVisible = () => {
      if (document.visibilityState === 'visible') {
        void refreshMissedNotifications();
      }
    };
    document.addEventListener('visibilitychange', rehydrateOnVisible);

    const channel = supabase
      .channel(`incoming-message-alert:${user.id}`)
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'notifications',
          filter: `user_id=eq.${user.id}`,
        },
        (payload) => {
          showNotification(payload.new as Notification);
        }
      )
      .subscribe();

    return () => {
      window.clearInterval(notificationPoll);
      document.removeEventListener('visibilitychange', rehydrateOnVisible);
      supabase.removeChannel(channel);
      document.removeEventListener('pointerdown', unlockAudio);
      document.removeEventListener('keydown', unlockAudio);
      audioContextRef.current?.close().catch(() => undefined);
      audioContextRef.current = null;
    };
  }, [router, user, pushCopy, locale, creditAlertCopy, criticalCopy, duplicateCopy]);

  return null;
}
