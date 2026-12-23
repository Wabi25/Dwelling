import React, { useEffect, useMemo, useRef, useState } from 'react';
import { deleteDoc, doc, serverTimestamp, writeBatch } from 'firebase/firestore';
import { AtSign, MessageSquare, Send, Trash2 } from 'lucide-react';
import { db, handleFirestoreError, OperationType } from '../firebase';
import { SCHEMA_LIMITS, type StaffMessage, type UserProfile } from '../types';
import { clampStr, formatRoleLabel, generateSafeId, isOwnerOrAdminRole } from '../utils/format';

interface StaffChatViewProps {
  currentUser: UserProfile;
  messages: StaffMessage[];
  staffMembers: UserProfile[];
}

interface MentionOption {
  uid: string;
  label: string;
  token: string;
  subtitle: string;
  isEveryone?: boolean;
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export const StaffChatView: React.FC<StaffChatViewProps> = ({
  currentUser,
  messages,
  staffMembers,
}) => {
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const [mentionStartIdx, setMentionStartIdx] = useState<number>(-1);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const canModerate = isOwnerOrAdminRole(currentUser.role);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages.length]);

  const mentionOptions = useMemo<MentionOption[]>(() => {
    const list: MentionOption[] = [
      {
        uid: '__everyone__',
        label: 'Everyone (Management)',
        token: '@everyone',
        subtitle: 'Notify all managers, admins & owners',
        isEveryone: true,
      },
    ];
    for (const member of staffMembers) {
      if (member.uid === currentUser.uid) continue;
      const cleanName = member.fullName.trim();
      if (!cleanName) continue;
      list.push({
        uid: member.uid,
        label: cleanName,
        token: `@${cleanName}`,
        subtitle: `${formatRoleLabel(member.role)} · ${member.email}`,
      });
    }
    return list;
  }, [staffMembers, currentUser.uid]);

  const filteredMentions = useMemo(() => {
    if (mentionQuery === null) return [];
    const q = mentionQuery.toLowerCase();
    if (!q) return mentionOptions;
    return mentionOptions.filter(
      (opt) =>
        opt.label.toLowerCase().includes(q) ||
        opt.token.toLowerCase().includes(q) ||
        opt.subtitle.toLowerCase().includes(q),
    );
  }, [mentionOptions, mentionQuery]);

  // All valid mention tokens (including current user so their own name highlights)
  const highlightTokens = useMemo(() => {
    const tokens = ['@everyone', '@all'];
    for (const member of staffMembers) {
      if (member.fullName.trim()) tokens.push(`@${member.fullName.trim()}`);
    }
    return tokens.sort((a, b) => b.length - a.length);
  }, [staffMembers]);

  const renderMessageText = (text: string, mine: boolean) => {
    if (highlightTokens.length === 0) return text;
    const regex = new RegExp(`(${highlightTokens.map(escapeRegExp).join('|')})`, 'gi');
    const parts = text.split(regex);
    return parts.map((part, idx) => {
      const isMention = highlightTokens.some((t) => t.toLowerCase() === part.toLowerCase());
      if (!isMention) return <React.Fragment key={idx}>{part}</React.Fragment>;
      return (
        <span
          key={idx}
          className={`font-semibold rounded px-1 py-0.5 ${
            mine ? 'bg-white/20 text-white' : 'bg-[#F0FDF4] text-[#14532D]'
          }`}
        >
          {part}
        </span>
      );
    });
  };

  const isMentioningMe = (text: string): boolean => {
    const lower = text.toLowerCase();
    if (lower.includes('@everyone') || lower.includes('@all')) return true;
    const myName = currentUser.fullName.trim().toLowerCase();
    return Boolean(myName && lower.includes(`@${myName}`));
  };

  const handleDraftChange = (value: string, caretPos: number | null) => {
    setDraft(value);
    const cursor = caretPos ?? value.length;
    const slice = value.slice(0, cursor);
    const lastAt = slice.lastIndexOf('@');
    if (lastAt === -1) {
      setMentionQuery(null);
      setMentionStartIdx(-1);
      return;
    }
    // Only trigger @mention if preceded by start-of-string or whitespace
    if (lastAt > 0 && !/\s/.test(slice[lastAt - 1])) {
      setMentionQuery(null);
      setMentionStartIdx(-1);
      return;
    }
    const queryAfterAt = slice.slice(lastAt + 1);
    if (queryAfterAt.includes('\n') || queryAfterAt.length > 32) {
      setMentionQuery(null);
      setMentionStartIdx(-1);
      return;
    }
    setMentionStartIdx(lastAt);
    setMentionQuery(queryAfterAt);
  };

  const insertMention = (opt: MentionOption) => {
    const cursor = inputRef.current?.selectionStart ?? draft.length;
    const start = mentionStartIdx >= 0 ? mentionStartIdx : cursor;
    const before = draft.slice(0, start);
    const after = draft.slice(cursor);
    const spacer = after.startsWith(' ') ? '' : ' ';
    const needsLeadSpace = before.length > 0 && !/\s$/.test(before) ? ' ' : '';
    const next = `${before}${needsLeadSpace}${opt.token}${spacer}${after}`;
    setDraft(next);
    setMentionQuery(null);
    setMentionStartIdx(-1);
    window.requestAnimationFrame(() => {
      if (inputRef.current) {
        const nextPos = (before + needsLeadSpace + opt.token + spacer).length;
        inputRef.current.focus();
        inputRef.current.setSelectionRange(nextPos, nextPos);
      }
    });
  };

  const triggerMentionButton = () => {
    const needsSpace = draft.length > 0 && !/\s$/.test(draft);
    const next = `${draft}${needsSpace ? ' ' : ''}@`;
    setDraft(next);
    setMentionStartIdx(next.length - 1);
    setMentionQuery('');
    window.requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
  };

  const sendMessage = async () => {
    const text = clampStr(draft, SCHEMA_LIMITS.chatTextMax);
    if (!text || sending) return;
    if (currentUser.role === 'tenant') return;

    setError(null);
    setSending(true);
    try {
      const id = generateSafeId('msg');
      const batch = writeBatch(db);
      batch.set(doc(db, 'staffMessages', id), {
        id,
        senderUid: currentUser.uid,
        senderName: currentUser.fullName,
        senderRole: currentUser.role,
        text,
        createdAt: serverTimestamp(),
      });

      // Dispatch real-time mention notifications to targeted management accounts
      const lower = text.toLowerCase();
      const pingAll = lower.includes('@everyone') || lower.includes('@all');
      const recipients = new Set<string>();
      for (const member of staffMembers) {
        if (member.uid === currentUser.uid) continue;
        const memberName = member.fullName.trim().toLowerCase();
        if (pingAll || (memberName && lower.includes(`@${memberName}`))) {
          recipients.add(member.uid);
        }
      }

      for (const recipientUid of recipients) {
        const notifId = generateSafeId('ntf');
        batch.set(doc(db, 'notifications', notifId), {
          id: notifId,
          recipientUid,
          senderUid: currentUser.uid,
          senderName: currentUser.fullName,
          type: 'chat_message',
          title: clampStr(
            pingAll
              ? `${currentUser.fullName} mentioned @everyone`
              : `${currentUser.fullName} mentioned you in Team Chat`,
            SCHEMA_LIMITS.notifTitleMax,
          ),
          body: clampStr(text, SCHEMA_LIMITS.notifBodyMax),
          relatedId: id,
          read: false,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }

      await batch.commit();
      setDraft('');
      setMentionQuery(null);
      setMentionStartIdx(-1);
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
            Private channel for owners, admins, and managers. Type <span className="font-mono font-medium">@</span> to mention and alert a teammate.
          </p>
        </div>
        <p className="text-xs font-medium text-slate-500 whitespace-nowrap shrink-0">
          {staffMembers.length} {staffMembers.length === 1 ? 'staff member' : 'staff members'}
        </p>
      </div>

      {/* Chat container */}
      <div className="flex-1 min-h-0 flex flex-col bg-white border border-slate-200/80 rounded-2xl overflow-hidden relative">
        {/* Scrollable message stream */}
        <div className="flex-1 overflow-y-auto px-4 sm:px-5 py-4 space-y-3">
          {messages.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-center px-6 py-10">
              <MessageSquare className="w-7 h-7 text-slate-300" />
              <p className="mt-2.5 text-sm font-medium text-slate-900">No messages yet</p>
              <p className="mt-1 text-xs text-slate-500 max-w-xs">
                Coordinate unit maintenance, tenant payment confirmations, and billing reminders. Use @name to send a direct alert.
              </p>
            </div>
          ) : (
            messages.map((msg) => {
              const mine = msg.senderUid === currentUser.uid;
              const canDelete = mine || canModerate;
              const mentionedMe = !mine && isMentioningMe(msg.text);
              return (
                <div key={msg.id} className={`flex ${mine ? 'justify-end' : 'justify-start'}`}>
                  <div className={`group max-w-[85%] sm:max-w-[72%] flex flex-col ${mine ? 'items-end' : 'items-start'}`}>
                    <div className="flex items-center gap-1.5 mb-1 px-1 text-[11px] text-slate-500">
                      {!mine && <span className="font-medium text-slate-700">{msg.senderName}</span>}
                      {!mine && <span aria-hidden="true">·</span>}
                      <span className="capitalize">{formatRoleLabel(msg.senderRole)}</span>
                      <span aria-hidden="true">·</span>
                      <span>{formatTime(msg)}</span>
                      {mentionedMe && (
                        <span className="font-semibold text-[#B45309]">· Mentioned</span>
                      )}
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
                            : mentionedMe
                              ? 'bg-amber-50 border border-amber-200 text-slate-900 rounded-bl-sm'
                              : 'bg-slate-100 text-slate-900 rounded-bl-sm'
                        }`}
                      >
                        {renderMessageText(msg.text, mine)}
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

        {/* @Mention autocomplete menu */}
        {mentionQuery !== null && filteredMentions.length > 0 && (
          <div
            role="listbox"
            aria-label="Mention management account"
            className="mx-3 sm:mx-4 mb-2 rounded-xl bg-white border border-slate-200 shadow-lg max-h-52 overflow-y-auto divide-y divide-slate-100"
          >
            {filteredMentions.map((opt) => (
              <button
                key={opt.uid}
                type="button"
                role="option"
                aria-selected="false"
                onClick={() => insertMention(opt)}
                className="w-full px-3.5 py-2.5 text-left hover:bg-[#F0FDF4] transition-colors flex items-center justify-between gap-3 cursor-pointer"
              >
                <div className="min-w-0">
                  <p className="text-sm font-medium text-slate-900 truncate">
                    {opt.token}
                  </p>
                  <p className="text-xs text-slate-500 truncate">{opt.subtitle}</p>
                </div>
                <span className="text-[11px] font-medium text-[#14532D] shrink-0">Mention</span>
              </button>
            ))}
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
          <button
            type="button"
            onClick={triggerMentionButton}
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600 hover:text-[#14532D] hover:bg-[#F0FDF4] transition-colors cursor-pointer shrink-0"
            title="Mention management account"
            aria-label="Mention management account"
          >
            <AtSign className="w-4 h-4" />
          </button>
          <textarea
            ref={inputRef}
            rows={1}
            value={draft}
            onChange={(e) => handleDraftChange(e.target.value, e.target.selectionStart)}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && mentionQuery !== null) {
                setMentionQuery(null);
                setMentionStartIdx(-1);
                return;
              }
              if (e.key === 'Tab' && mentionQuery !== null && filteredMentions.length > 0) {
                e.preventDefault();
                insertMention(filteredMentions[0]);
                return;
              }
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void sendMessage();
              }
            }}
            maxLength={SCHEMA_LIMITS.chatTextMax}
            placeholder="Message team or type @ to mention..."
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
