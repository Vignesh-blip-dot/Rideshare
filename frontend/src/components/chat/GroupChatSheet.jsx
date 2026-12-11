import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, ArrowDown, Send, ShieldAlert, X } from 'lucide-react';
import { messageApi } from '../../api/endpoints';
import { useSocket } from '../../context/SocketContext';
import { useToast } from '../../context/ToastContext';
import { formatTime } from '../../utils/formatters';
import { Button } from '../ui/Primitives';

function getId(val) {
  if (!val) return '';
  return String(val._id || val.id || val);
}

/**
 * Slide-up mobile chat sheet / centered desktop dialog for real-time group messaging.
 */
export function GroupChatSheet({
  open,
  onClose,
  groupId,
  groupTitle = 'Group Chat',
  memberCount = 0,
  currentUserId = '',
  onMessagesRead,
}) {
  const { socket, connected } = useSocket();
  const { showToast } = useToast();

  const [messages, setMessages] = useState([]);
  const [loading, setLoading] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [hasMoreOlder, setHasMoreOlder] = useState(false);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [showScrollBottom, setShowScrollBottom] = useState(false);

  const listRef = useRef(null);
  const bottomRef = useRef(null);
  const onMessagesReadRef = useRef(onMessagesRead);
  const showToastRef = useRef(showToast);

  useEffect(() => {
    onMessagesReadRef.current = onMessagesRead;
  }, [onMessagesRead]);

  useEffect(() => {
    showToastRef.current = showToast;
  }, [showToast]);

  const scrollToBottom = useCallback((behavior = 'smooth') => {
    bottomRef.current?.scrollIntoView({ behavior });
    setShowScrollBottom(false);
  }, []);

  const isNearBottom = () => {
    const el = listRef.current;
    if (!el) return true;
    return el.scrollHeight - el.scrollTop - el.clientHeight < 140;
  };

  const upsertMessage = useCallback((incoming) => {
    if (!incoming?._id) return;
    setMessages((prev) => {
      if (prev.some((m) => String(m._id) === String(incoming._id))) {
        return prev;
      }
      return [...prev, incoming];
    });
  }, []);

  // Reset cached messages if the user switches to a different group
  useEffect(() => {
    setMessages([]);
    setHasMoreOlder(false);
  }, [groupId]);

  // Load initial message batch only when sheet opens or groupId changes
  useEffect(() => {
    if (!open || !groupId) return undefined;
    let active = true;

    setLoading(true);
    messageApi
      .list(groupId, { limit: 50 })
      .then((data) => {
        if (!active) return;
        const rows = data?.messages || [];
        setMessages(rows);
        setHasMoreOlder(rows.length >= 50);
        onMessagesReadRef.current?.();
        window.setTimeout(() => scrollToBottom('auto'), 40);
      })
      .catch((error) => {
        if (!active) return;
        showToastRef.current?.({
          type: 'error',
          title: 'Could not load chat',
          message: error.message,
        });
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [open, groupId, scrollToBottom]);

  // Listen for real-time incoming messages while open
  useEffect(() => {
    if (!open || !socket || !groupId) return undefined;

    const handleIncoming = (msg) => {
      if (!msg || String(msg.groupId) !== String(groupId)) return;
      const shouldStick = isNearBottom();
      upsertMessage(msg);
      onMessagesReadRef.current?.();
      if (shouldStick) {
        window.setTimeout(() => scrollToBottom('smooth'), 30);
      } else {
        setShowScrollBottom(true);
      }
    };

    socket.on('chat:message', handleIncoming);
    return () => {
      socket.off('chat:message', handleIncoming);
    };
  }, [open, socket, groupId, upsertMessage, scrollToBottom]);

  // Close on Escape key
  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') onClose?.();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  const handleLoadOlder = async () => {
    if (!groupId || loadingOlder || messages.length === 0) return;
    setLoadingOlder(true);
    const prevHeight = listRef.current?.scrollHeight || 0;
    try {
      const oldestCreatedAt = messages[0]?.createdAt;
      const data = await messageApi.list(groupId, {
        before: oldestCreatedAt,
        beforeId: messages[0]?._id,
        limit: 50,
      });
      const older = data?.messages || [];
      setHasMoreOlder(older.length >= 50);
      if (older.length > 0) {
        setMessages((prev) => {
          const existingIds = new Set(prev.map((m) => String(m._id)));
          const uniqueOlder = older.filter((m) => !existingIds.has(String(m._id)));
          return [...uniqueOlder, ...prev];
        });
        window.setTimeout(() => {
          if (listRef.current) {
            listRef.current.scrollTop = listRef.current.scrollHeight - prevHeight;
          }
        }, 20);
      }
    } catch (error) {
      showToast({ type: 'error', title: 'Could not load older messages', message: error.message });
    } finally {
      setLoadingOlder(false);
    }
  };

  const handleSend = async (e) => {
    e.preventDefault();
    const text = draft.trim();
    if (!text || sending || !groupId) return;

    setSending(true);
    try {
      const response = await messageApi.send(groupId, text);
      const sentMessage = response?.message;

      if (sentMessage) {
        upsertMessage(sentMessage);
      }
      setDraft('');
      window.setTimeout(() => scrollToBottom('smooth'), 30);
    } catch (error) {
      showToast({ type: 'error', title: 'Message not sent', message: error.message });
    } finally {
      setSending(false);
    }
  };

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[1200] flex items-end justify-center bg-[#0b1f16]/45 backdrop-blur-[2px] sm:items-center sm:p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Group chat"
    >
      <div
        className="flex h-[86dvh] w-full flex-col overflow-hidden rounded-t-3xl bg-white shadow-2xl sm:h-[600px] sm:max-w-lg sm:rounded-3xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-emerald-950/10 bg-[#f6faf7] px-4 py-3.5">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h2 className="truncate text-base font-extrabold text-[#0b1f16]">Group Chat</h2>
              <span
                className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold ${
                  connected ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800'
                }`}
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    connected ? 'bg-emerald-600' : 'bg-amber-600'
                  }`}
                />
                {connected ? 'Live' : 'Reconnecting'}
              </span>
            </div>
            <p className="truncate text-xs text-slate-500">
              {groupTitle}
              {memberCount > 0 ? ` · ${memberCount} riders` : ''}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-full p-2 text-slate-500 transition hover:bg-emerald-100/70 hover:text-[#0b1f16]"
            aria-label="Close group chat"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Message List */}
        <div
          ref={listRef}
          onScroll={() => {
            if (isNearBottom()) setShowScrollBottom(false);
          }}
          className="relative flex-1 space-y-2.5 overflow-y-auto bg-[#f6faf7] px-4 py-3"
        >
          {hasMoreOlder && (
            <div className="flex justify-center pb-1">
              <button
                type="button"
                onClick={handleLoadOlder}
                disabled={loadingOlder}
                className="rounded-full border border-emerald-950/10 bg-white px-3 py-1 text-[11px] font-semibold text-emerald-800 hover:bg-emerald-50 disabled:opacity-50"
              >
                {loadingOlder ? 'Loading...' : 'Load older messages'}
              </button>
            </div>
          )}

          {loading && messages.length === 0 ? (
            <div className="py-12 text-center text-xs font-medium text-slate-500">
              Loading conversation...
            </div>
          ) : messages.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-emerald-950/15 bg-white p-6 text-center">
              <p className="text-sm font-bold text-[#0b1f16]">No messages yet</p>
              <p className="mt-1 text-xs text-slate-500">
                Coordinate pickup spot, cab color, or timing with your group here.
              </p>
            </div>
          ) : (
            messages.map((msg) => {
              const type = msg.messageType || 'TEXT';
              const senderId = getId(msg.senderId);
              const senderName =
                (typeof msg.senderId === 'object' ? msg.senderId?.name : '') || 'Rider';
              const isMine = Boolean(currentUserId) && senderId === String(currentUserId);

              if (type === 'SYSTEM') {
                return (
                  <div key={msg._id} className="flex justify-center py-0.5">
                    <span className="max-w-[90%] rounded-full border border-emerald-950/10 bg-white px-3 py-1 text-center text-[11px] font-medium text-slate-600">
                      {msg.text} · {formatTime(msg.createdAt)}
                    </span>
                  </div>
                );
              }

              if (type === 'SOS') {
                return (
                  <div
                    key={msg._id}
                    className="rounded-2xl border border-[#f8c6c6] bg-[#fde8e8] p-3 text-[#b91c1c] shadow-xs"
                  >
                    <div className="mb-1 flex items-center justify-between gap-2 text-[11px] font-extrabold uppercase tracking-wide">
                      <span className="inline-flex items-center gap-1">
                        <ShieldAlert className="h-3.5 w-3.5" />
                        Emergency SOS · {senderName}
                      </span>
                      <span>{formatTime(msg.createdAt)}</span>
                    </div>
                    <p className="text-xs font-semibold leading-relaxed">{msg.text}</p>
                  </div>
                );
              }

              return (
                <div
                  key={msg._id}
                  className={`flex flex-col ${isMine ? 'items-end' : 'items-start'}`}
                >
                  {!isMine && (
                    <span className="mb-0.5 ml-2 text-[11px] font-bold text-slate-600">
                      {senderName}
                    </span>
                  )}
                  <div
                    className={`max-w-[82%] rounded-2xl px-3.5 py-2 text-sm leading-relaxed shadow-xs ${
                      isMine
                        ? 'rounded-br-sm bg-emerald-600 text-white'
                        : 'rounded-bl-sm border border-emerald-950/10 bg-white text-[#0b1f16]'
                    }`}
                  >
                    <p className="whitespace-pre-wrap break-words">{msg.text}</p>
                    <p
                      className={`mt-1 text-right text-[10px] ${
                        isMine ? 'text-emerald-100' : 'text-slate-400'
                      }`}
                    >
                      {formatTime(msg.createdAt)}
                    </p>
                  </div>
                </div>
              );
            })
          )}
          <div ref={bottomRef} />
        </div>

        {showScrollBottom && (
          <div className="flex justify-center bg-[#f6faf7] pb-1">
            <button
              type="button"
              onClick={() => scrollToBottom('smooth')}
              className="inline-flex items-center gap-1 rounded-full bg-[#0b1f16] px-3 py-1 text-[11px] font-bold text-white shadow-md"
            >
              <ArrowDown className="h-3 w-3" />
              Latest messages
            </button>
          </div>
        )}

        {/* Composer */}
        <form
          onSubmit={handleSend}
          className="flex items-center gap-2 border-t border-emerald-950/10 bg-white px-3 py-2.5 pb-[max(0.75rem,env(safe-area-inset-bottom))]"
        >
          <input
            type="text"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            maxLength={2000}
            placeholder="Message your group..."
            className="h-11 flex-1 rounded-2xl border border-emerald-950/10 bg-[#f2f7f4] px-3.5 text-sm text-[#0b1f16] placeholder:text-slate-400 focus:border-emerald-600 focus:bg-white focus:outline-none"
          />
          <Button
            type="submit"
            size="md"
            disabled={!draft.trim() || sending}
            loading={sending}
            aria-label="Send message"
            className="shrink-0"
          >
            <Send className="h-4 w-4" />
          </Button>
        </form>
      </div>
    </div>
  );
}

