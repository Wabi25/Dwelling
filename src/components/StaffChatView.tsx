import React, { useEffect, useRef, useState } from 'react';
import { deleteDoc, doc, serverTimestamp, setDoc } from 'firebase/firestore';
import { MessageSquare, Send, Trash2 } from 'lucide-react';
import { db, handleFirestoreError, OperationType } from '../firebase';
import { SCHEMA_LIMITS, type StaffMessage, type UserProfile } from '../types';
import { clampStr, formatRoleLabel, generateSafeId, isOwnerOrAdminRole } from '../utils/format';

interface StaffChatViewProps {
  currentUser: UserProfile;
  messages: StaffMessage[];
  staffMembers: UserProfile[];
}

export const StaffChatView: React.FC<StaffChatViewProps> = ({
  currentUser,
  messages,
  staffMembers,
}) => {
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const canModerate = isOwnerOrAdminRole(currentUser.role);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages.length]);

  const sendMessage = async () => {
    const text = clampStr(draft, SCHEMA_LIMITS.chatTextMax);
    if (!text || sending) return;
    if (currentUser.role === 'tenant') return;

    setError(null);
    setSending(true);
    try {
      const id = generateSafeId('msg');
      await setDoc(doc(db, 'staffMessages', id), {
        id,
        senderUid: currentUser.uid,
        senderName: currentUser.fullName,
        senderRole: currentUser.role,
        text,
        createdAt: serverTimestamp(),
      });
      setDraft('');
    } catch (err) {
      if (err instanceof Error && err.message.includes('Missing or insufficient permissions')) {
        handleFirestoreError(err, OperationType.CREATE, 'staffMessages');
      }
      setError(err instanceof Error ? err.message : 'Could not send message.');
    } finally {
      setSending(false);
    }
  };

  const handleDelete = async (msg: StaffMessage) => {
    try {
      await deleteDoc(doc(db, 'staffMessages', msg.id));
    } catch (err) {
      if (err instanceof Error && err.message.includes('Missing or insufficient permissions')) {
        handleFirestoreError(err, OperationType.DELETE, `staffMessages/${msg.id}`);
      }
      setError(err instanceof Error ? err.message : 'Could not delete message.');
    }
  };

  const formatTime = (msg: StaffMessage): string => {
    if (!msg.createdAt || typeof msg.createdAt.toDate !== 'function') return 'Sending...';
    const d = msg.createdAt.toDate();
    const isToday = d.toDateString() === new Date().toDateString();
    return isToday
      ? d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
      : d.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  };

  return (
    <div className="flex flex-col h-[calc(100dvh-10.5rem)] lg:h-[calc(100dvh-5rem)] min-h-[420px] max-h-[900px]">
      {/* Header */}
      <div className="shrink-0 flex flex-col sm:flex-row sm:items-end justify-between gap-2 pb-4">
        <div>
          <h1 className="font-display text-2xl sm:text-3xl font-semibold text-slate-900 tracking-tight">
            Management Chat
          </h1>
          <p className="mt-1 text-sm text-slate-500">
            Private real-time channel for owners, admins, and managers only. Tenants cannot see this chat.
          </p>
        </div>
        <p className="text-xs font-medium text-slate-500 whitespace-nowrap shrink-0">
          {staffMembers.length} {staffMembers.length === 1 ? 'staff member' : 'staff members'}
        </p>
      </div>

      {/* Chat container */}
      <div className="flex-1 min-h-0 flex flex-col bg-white border border-slate-200/80 rounded-2xl overflow-hidden">
        {/* Scrollable message stream */}
        <div className="flex-1 overflow-y-auto px-4 sm:px-5 py-4 space-y-3">
          {messages.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-center px-6 py-10">
              <MessageSquare className="w-7 h-7 text-slate-300" />
              <p className="mt-2.5 text-sm font-medium text-slate-900">No messages yet</p>
              <p className="mt-1 text-xs text-slate-500 max-w-xs">
                Coordinate unit maintenance, tenant payment confirmations, and billing reminders with your team here.
              </p>
            </div>
          ) : (
            messages.map((msg) => {
              const mine = msg.senderUid === currentUser.uid;
              const canDelete = mine || canModerate;
              return (
                <div key={msg.id} className={`flex ${mine ? 'justify-end' : 'justify-start'}`}>
                  <div className={`group max-w-[85%] sm:max-w-[72%] flex flex-col ${mine ? 'items-end' : 'items-start'}`}>
                    <div className="flex items-center gap-1.5 mb-1 px-1 text-[11px] text-slate-500">
                      {!mine && <span className="font-medium text-slate-700">{msg.senderName}</span>}
                      {!mine && <span aria-hidden="true">·</span>}
                      <span className="capitalize">{formatRoleLabel(msg.senderRole)}</span>
                      <span aria-hidden="true">·</span>
                      <span>{formatTime(msg)}</span>
                    </div>
                    <div className={`flex items-end gap-1.5 ${mine ? 'flex-row' : 'flex-row-reverse'}`}>
                      {canDelete && (
                        <button
                          type="button"
                          onClick={() => void handleDelete(msg)}
                          className="opacity-60 sm:opacity-0 sm:group-hover:opacity-100 min-h-[28px] min-w-[28px] flex items-center justify-center rounded-lg text-slate-400 hover:text-[#B91C1C] hover:bg-red-50 transition-all cursor-pointer shrink-0"
                          title="Delete message"
                          aria-label="Delete message"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                      <div
                        className={`rounded-2xl px-3.5 py-2.5 text-sm leading-relaxed whitespace-pre-wrap break-words ${
                          mine
                            ? 'bg-[#14532D] text-white rounded-br-sm'
                            : 'bg-slate-100 text-slate-900 rounded-bl-sm'
                        }`}
                      >
                        {msg.text}
                      </div>
                    </div>
                  </div>
                </div>
              );
            })
          )}
          <div ref={bottomRef} />
        </div>

        {error && (
          <div className="mx-4 mb-2 rounded-xl bg-red-50 border border-red-200 px-3 py-2 text-xs text-red-800">
            {error}
          </div>
        )}

        {/* Composer */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void sendMessage();
          }}
          className="shrink-0 p-3 sm:p-4 border-t border-slate-100 bg-slate-50/60 flex items-end gap-2"
        >
          <textarea
            rows={1}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void sendMessage();
              }
            }}
            maxLength={SCHEMA_LIMITS.chatTextMax}
            placeholder="Message owners, admins & managers..."
            className="flex-1 min-h-[44px] max-h-28 resize-none px-3.5 py-2.5 rounded-xl bg-white border border-slate-200 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#14532D]/20 focus:border-[#14532D]"
          />
          <button
            type="submit"
            disabled={sending || !draft.trim()}
            aria-label="Send message"
            className="min-h-[44px] min-w-[44px] px-4 inline-flex items-center justify-center gap-1.5 rounded-xl bg-[#14532D] text-white text-sm font-medium hover:bg-[#166534] disabled:opacity-50 transition-colors cursor-pointer shrink-0"
          >
            <Send className="w-4 h-4" />
            <span className="hidden sm:inline">Send</span>
          </button>
        </form>
      </div>
    </div>
  );
};
