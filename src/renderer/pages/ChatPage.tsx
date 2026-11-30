import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  Bot, ChatAttachment, ChatConversation, ChatEventStatus, ChatForwardNode, ChatMessage, ChatRetryPayload,
  GroupFileCapacity, GroupFileItem
} from '../../shared/types';
import { Card, Chip, Empty, Icon, PageHead } from '../ui';

interface Props {
  onToast: (text: string, kind?: 'ok' | 'err' | 'info') => void;
}

/** 秒级时间戳 → HH:MM（今天）/ MM-DD HH:MM（更早）。 */
function fmtTime(sec: number): string {
  if (!sec || !Number.isFinite(sec)) return '';
  const d = new Date(sec * 1000);
  const now = new Date();
  const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
  const p = (n: number): string => String(n).padStart(2, '0');
  const hm = `${p(d.getHours())}:${p(d.getMinutes())}`;
  return sameDay ? hm : `${p(d.getMonth() + 1)}-${p(d.getDate())} ${hm}`;
}

/** 消息里若有 forward 段，取第一个资源 id（resid，字符串，可能是长数字/含字母）。 */
function forwardIdOf(m: ChatMessage): string | null {
  for (const s of m.segments) {
    if (s.type === 'forward') {
      const id = String(s.data?.id ?? '').trim();
      if (id) return id;
    }
  }
  return null;
}

function replyLabel(m: ChatMessage): string | null {
  if (m.replyTo) return `回复 #${m.replyTo}`;
  for (const s of m.segments) if (s.type === 'reply') return '回复消息';
  return null;
}

/** 字节数 → 人类可读（群文件列表 / 容量条用）。 */
function fmtSize(bytes: number): string {
  const b = Number(bytes);
  if (!Number.isFinite(b) || b <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  let v = b;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i += 1; }
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

/** 发送失败的气泡（界面上保留并可重试）。 */
interface FailedMsg {
  id: string;
  botId: string;
  convKey: string;
  text: string;
  reason: string;
  payload: ChatRetryPayload;
}

export function ChatPage({ onToast }: Props): JSX.Element {
  const api = window.shellApi;
  const [bots, setBots] = useState<Bot[]>([]);
  const [botId, setBotId] = useState('');
  const [convs, setConvs] = useState<ChatConversation[]>([]);
  const [convKey, setConvKey] = useState('');
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [convSearch, setConvSearch] = useState('');
  const [loadingConvs, setLoadingConvs] = useState(false);
  const [loadingMsgs, setLoadingMsgs] = useState(false);
  const [sending, setSending] = useState(false);
  const [input, setInput] = useState('');
  const [replyTo, setReplyTo] = useState<number | null>(null);
  const [atUserId, setAtUserId] = useState('');
  const [eventStatus, setEventStatus] = useState<ChatEventStatus>({ on: false, text: '未连接' });
  /**
   * 用户是否「想开实时」—— 与 SSE 连接状态灯彻底解耦（QA P1-D）。
   * 状态灯在探测 / 重连阶段会推 on:false，不能拿它当按钮开关依据，否则：
   *   · 切 Bot 时误判「没开实时」而不重订阅；
   *   · 探测阶段用户点按钮变成「再开一次」而不是关闭。
   * state 驱动按钮渲染，ref 供异步回调读最新值。
   */
  const [eventsWanted, setEventsWanted] = useState(false);
  const eventsWantedRef = useRef(false);
  const [storeDir, setStoreDir] = useState('');
  const [searchMode, setSearchMode] = useState(false);
  const [searchKeyword, setSearchKeyword] = useState('');
  const [searchResults, setSearchResults] = useState<ChatMessage[]>([]);
  const [searching, setSearching] = useState(false);
  const [forwardNodes, setForwardNodes] = useState<ChatForwardNode[] | null>(null);
  const [forwardLoading, setForwardLoading] = useState(false);
  /** 清空二次确认：'current' 清当前会话 / 'all' 清该 Bot 全部 */
  const [confirmClear, setConfirmClear] = useState<'' | 'current' | 'all'>('');
  /** 待发送附件（图片 / 文件）。切会话时清空，避免把 A 的附件发给 B。 */
  const [attachments, setAttachments] = useState<ChatAttachment[]>([]);
  /** 输入框是否正在拖拽悬停（用于高亮提示） */
  const [dropActive, setDropActive] = useState(false);
  /** 发送失败的消息气泡（可重试）。 */
  const [failedMsgs, setFailedMsgs] = useState<FailedMsg[]>([]);
  /** 各会话未读数（主进程推送）。 */
  const [unread, setUnread] = useState<Record<string, number>>({});
  /* ---- 群文件（P2-6） ---- */
  /** 群文件弹层是否打开。 */
  const [gfOpen, setGfOpen] = useState(false);
  /** 当前目录清单。 */
  const [gfItems, setGfItems] = useState<GroupFileItem[]>([]);
  /** 目录面包屑栈（末项 = 当前目录；空 = 根目录）。 */
  const [gfStack, setGfStack] = useState<Array<{ id: string; name: string }>>([]);
  /** 容量信息（内核给不出就为 null）。 */
  const [gfCapacity, setGfCapacity] = useState<GroupFileCapacity | null>(null);
  const [gfLoading, setGfLoading] = useState(false);
  const [gfBusy, setGfBusy] = useState(false);
  const [gfError, setGfError] = useState('');
  /** 新建目录的输入框（打开中）。 */
  const [gfNewFolder, setGfNewFolder] = useState(false);
  const [gfNewName, setGfNewName] = useState('');
  /** 正在重命名的条目 id + 输入值（不用原生 prompt）。 */
  const [gfRenameId, setGfRenameId] = useState('');
  const [gfRenameName, setGfRenameName] = useState('');
  /** 待删除条目 id（弹出二次确认条）。 */
  const [gfDeleteId, setGfDeleteId] = useState('');

  const messagesRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  // 事件订阅用的最新值（effect 同步，避免渲染期写 ref）
  const botIdRef = useRef(botId);
  const convKeyRef = useRef(convKey);
  // 请求防串台：epoch 在切 Bot / 切会话时自增；convSeq / msgSeq 各自标记最新一次请求
  const epochRef = useRef(0);
  const convSeqRef = useRef(0);
  const msgSeqRef = useRef(0);
  const forwardSeqRef = useRef(0);
  /** 订阅操作序号：让在途的 chatEventsStart 回包失效（QA P1-D）。 */
  const eventsSeqRef = useRef(0);
  /** 群文件请求序号：弹层关闭 / 切会话后旧回包一律丢弃。 */
  const gfSeqRef = useRef(0);

  useEffect(() => { botIdRef.current = botId; }, [botId]);
  useEffect(() => { convKeyRef.current = convKey; }, [convKey]);

  /** 所有入口都走这里同步「用户意图」的 state 与 ref，避免两处不一致。 */
  const setWanted = useCallback((v: boolean): void => {
    eventsWantedRef.current = v;
    setEventsWanted(v);
  }, []);

  /* ---------------------------- 加载 ---------------------------- */
  useEffect(() => {
    void api.botsList().then(setBots).catch(() => setBots([]));
    void api.chatStoreInfo().then((r) => setStoreDir(r.dir)).catch(() => setStoreDir(''));
  }, [api]);

  useEffect(() => {
    if (!botId && bots.length > 0) setBotId(bots[0].id);
  }, [bots, botId]);

  /** 拉会话列表：带请求快照，过期回包丢弃（QA P1-4）。 */
  const loadConvs = useCallback(async (forBotId: string, silent = false): Promise<void> => {
    if (!forBotId) return;
    const epoch = epochRef.current;
    const seq = ++convSeqRef.current;
    if (!silent) setLoadingConvs(true);
    try {
      const r = await api.chatConversations(forBotId);
      if (epoch !== epochRef.current || seq !== convSeqRef.current || botIdRef.current !== forBotId) return;
      if (!r.ok) { onToast(r.reason ?? '会话列表获取失败', 'err'); if (!silent) setConvs([]); return; }
      setConvs(r.conversations);
      if (r.warnings?.length) onToast(r.warnings.join('；'), 'info');
    } catch (err) {
      onToast((err as Error).message, 'err');
    } finally {
      if (epoch === epochRef.current && seq === convSeqRef.current) setLoadingConvs(false);
    }
  }, [api, onToast]);

  /** 读历史：带请求快照，过期回包丢弃（QA P1-4）。 */
  const loadMessages = useCallback(async (forBotId: string, forConvKey: string, fromKernel = false): Promise<void> => {
    if (!forBotId || !forConvKey) { setMessages([]); return; }
    const epoch = epochRef.current;
    const seq = ++msgSeqRef.current;
    setLoadingMsgs(true);
    try {
      const r = await api.chatHistory(forBotId, forConvKey, 300, fromKernel);
      if (epoch !== epochRef.current || seq !== msgSeqRef.current
        || botIdRef.current !== forBotId || convKeyRef.current !== forConvKey) return;
      if (!r.ok) { onToast(r.reason ?? '历史读取失败', 'err'); return; }
      setMessages(r.messages);
      if (r.reason) onToast(r.reason, 'info');
    } catch (err) {
      onToast((err as Error).message, 'err');
    } finally {
      if (epoch === epochRef.current && seq === msgSeqRef.current) setLoadingMsgs(false);
    }
  }, [api, onToast]);

  useEffect(() => { void loadConvs(botId); }, [botId, loadConvs]);
  useEffect(() => { void loadMessages(botId, convKey, false); }, [botId, convKey, loadMessages]);

  /** 幂等插入/更新一条消息（按 id 去重）。 */
  const upsertMessage = useCallback((m: ChatMessage): void => {
    setMessages((prev) => prev.some((x) => x.id === m.id)
      ? prev.map((x) => x.id === m.id ? m : x)
      : [...prev, m]);
  }, []);

  /* ---------------------------- 实时消息 ---------------------------- */
  useEffect(() => {
    const offMsg = api.onChatMessage((m) => {
      if (m.botId !== botIdRef.current) return;
      // 被动撤回占位：重新拉当前会话历史让 recalled 生效
      if (m.id.includes(':recall:')) {
        void loadMessages(botIdRef.current, convKeyRef.current, false);
        return;
      }
      if (m.convKey === convKeyRef.current) {
        upsertMessage(m); // 当前会话：幂等追加/更新
      }
      // 会话摘要：无论是否当前会话都更新；新会话补项（QA P2-5）
      setConvs((prev) => {
        const idx = prev.findIndex((c) => c.key === m.convKey);
        const patch = { lastMessage: m.text.slice(0, 60), lastAt: m.time };
        if (idx >= 0) return prev.map((c, i) => i === idx ? { ...c, ...patch } : c);
        const p = m.convKey.split(':');
        const targetId = Number(p[1]);
        if (!Number.isFinite(targetId)) return prev;
        return [...prev, { key: m.convKey, kind: (p[0] === 'group' ? 'group' : 'private') as ChatConversation['kind'], targetId, name: `${p[0] === 'group' ? '群' : 'QQ'} ${targetId}`, ...patch }];
      });
    });
    const offStatus = api.onChatEventStatus((s) => {
      // 用户已关闭实时后，忽略该订阅的所有残留状态推送（含 on:false 的「重连中/已停止实时接收」），
      // 避免状态灯显示上一个 Bot 的残留文案（QA P2-6）
      if (!eventsWantedRef.current) return;
      setEventStatus(s);
    });
    return () => {
      offMsg(); offStatus();
      eventsWantedRef.current = false;
      void api.chatEventsStop();
    };
  }, [api, loadMessages, upsertMessage]);

  /** 自动滚到底（只滚消息容器，不动祖先） */
  useEffect(() => {
    if (!searchMode && messagesRef.current) messagesRef.current.scrollTop = messagesRef.current.scrollHeight;
  }, [messages, searchMode]);

  /* ---------------------------- 收到图片/语音的显示 ---------------------------- */
  /** 每条消息的媒体：`<msgId>` → { images: dataURL[], audios: dataURL[] }。 */
  const [mediaByMsg, setMediaByMsg] = useState<Record<string, { images: string[]; audios: string[] }>>({});
  /** 大图查看（点击图片放大）。 */
  const [lightbox, setLightbox] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const load = async (): Promise<void> => {
      for (const m of messages) {
        if (mediaByMsg[m.id]) continue;
        const imageSegs = m.segments.filter((s) => s.type === 'image');
        const audioSegs = m.segments.filter((s) => s.type === 'record');
        if (!imageSegs.length && !audioSegs.length) continue;
        const fetchOne = async (data: Record<string, unknown> | undefined, kind: 'image' | 'audio'): Promise<string | null> => {
          try {
            const srcRes = await api.chatMediaSource(data ?? {});
            if (!srcRes.ok || !srcRes.source) return null;
            const r = await api.chatMediaFetch(srcRes.source, kind);
            return r.ok && r.dataUrl ? r.dataUrl : null;
          } catch { return null; }
        };
        const imgResults = await Promise.all(imageSegs.map((s) => fetchOne(s.data, 'image')));
        const audResults = await Promise.all(audioSegs.map((s) => fetchOne(s.data, 'audio')));
        const images = imgResults.filter((x): x is string => x !== null);
        const audios = audResults.filter((x): x is string => x !== null);
        if (cancelled) return;
        if (!images.length && !audios.length) continue;
        setMediaByMsg((prev) => ({ ...prev, [m.id]: { images, audios } }));
      }
    };
    void load();
    return () => { cancelled = true; };
  }, [messages, api, mediaByMsg]);

  /* ---------------------------- 操作 ---------------------------- */
  /**
   * 对指定 Bot 发起订阅。seq 让过期的回包失效（切 Bot / 关闭期间旧结果不污染新界面）。
   * 主进程 chatEventsStart 是「先停旧再开新」的单例语义，调用顺序即生效顺序，
   * 所以过期时只丢弃 UI 结果、不额外 stop（避免误停已经开好的新订阅）。
   */
  const startEventsFor = async (forBotId: string, seq: number): Promise<void> => {
    setEventStatus({ on: false, text: '连接中…' });
    let r: { ok: boolean; reason?: string };
    try { r = await api.chatEventsStart(forBotId); }
    catch (err) {
      if (seq !== eventsSeqRef.current) return;
      setWanted(false);
      const text = (err as Error).message;
      setEventStatus({ on: false, text });
      onToast(text, 'err');
      return;
    }
    if (seq !== eventsSeqRef.current || !eventsWantedRef.current) return;
    if (!r.ok) {
      // ok:false 必须给明确提示并复位意图 / 状态，不能留着「实时接收中」的假象（QA P1-D）
      setWanted(false);
      const text = r.reason ?? '无法订阅实时消息';
      setEventStatus({ on: false, text });
      onToast(text, 'err');
      void api.chatEventsStop();
      return;
    }
    // ok:true：后续状态由 SSE 的 onStatus（探测 / 已连接 / 重连中）接管
  };

  /** 实时开关：以「用户意图」为准，不以连接状态灯为准（QA P1-D）。 */
  const toggleEvents = async (): Promise<void> => {
    if (!botId) return;
    if (eventsWantedRef.current) {
      setWanted(false);
      const seq = ++eventsSeqRef.current;
      try { await api.chatEventsStop(); }
      catch (err) { onToast((err as Error).message, 'err'); }
      if (seq === eventsSeqRef.current) setEventStatus({ on: false, text: '已停止' });
      return;
    }
    setWanted(true);
    const seq = ++eventsSeqRef.current;
    await startEventsFor(botId, seq);
  };

  const send = async (): Promise<void> => {
    if (!botId || !convKey || sending) return;
    if (!input.trim() && attachments.length === 0) return;
    // 请求快照：切 Bot / 切会话期间发出的旧回包一律丢弃（QA P1-E）
    const epoch = epochRef.current;
    const forBotId = botId;
    const forConvKey = convKey;
    const stillCurrent = (): boolean => epoch === epochRef.current
      && botIdRef.current === forBotId && convKeyRef.current === forConvKey;
    setSending(true);
    try {
      const at = /^\d+$/.test(atUserId.trim()) ? Number(atUserId.trim()) : undefined;
      const r = await api.chatSend(forBotId, forConvKey, input, replyTo ?? undefined, at, attachments);
      if (!stillCurrent()) return;
      if (!r.ok) {
        // 发送失败：把失败气泡留在界面上，并提供「重试」
        const reason = r.reason ?? '发送失败';
        const payload = r.failed;
        if (payload) {
          setFailedMsgs((prev) => [
            ...prev,
            {
              id: `fail-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
              botId: forBotId,
              convKey: forConvKey,
              text: payload.text,
              reason,
              payload
            }
          ]);
        }
        onToast(reason, 'err');
        return;
      }
      if (r.message) upsertMessage(r.message); // 不依赖跨进程事件，幂等兜底（QA P2-4）
      setInput('');
      setReplyTo(null);
      setAtUserId('');
      setAttachments([]);
      void loadConvs(forBotId, true);
      // 部分成功（消息已发但文件上传失败）要如实告知，不能当作全成功
      if (r.reason) onToast(r.reason, 'err');
    } catch (err) {
      if (stillCurrent()) onToast((err as Error).message, 'err');
    } finally {
      if (epoch === epochRef.current) setSending(false);
    }
  };

  /** 重试一条发送失败的消息。 */
  const retryFailed = async (f: FailedMsg): Promise<void> => {
    if (sending) return;
    setSending(true);
    try {
      const r = await api.chatSend(f.botId, f.convKey, f.payload.text,
        f.payload.replyTo, f.payload.atUserId, f.payload.attachments);
      if (!r.ok) { onToast(r.reason ?? '重试失败', 'err'); return; }
      setFailedMsgs((prev) => prev.filter((x) => x.id !== f.id));
      if (r.message) upsertMessage(r.message);
      onToast('已重新发送', 'ok');
    } catch (err) {
      onToast((err as Error).message, 'err');
    } finally {
      setSending(false);
    }
  };

  /* ---------------------------- 未读计数（P2-7） ---------------------------- */
  /** 订阅主进程的未读推送。 */
  useEffect(() => {
    const off = api.onChatUnread((u) => setUnread(u.unread));
    void api.chatUnread().then((u) => setUnread(u.unread)).catch(() => undefined);
    return off;
  }, [api]);

  /** 切换会话时：告知主进程当前会话（决定新消息是否计未读），并清零该会话未读。 */
  useEffect(() => {
    if (!convKey) { void api.chatSetActiveConv(''); return; }
    void api.chatSetActiveConv(convKey);
    void api.chatMarkRead(convKey).then((u) => setUnread(u.unread)).catch(() => undefined);
  }, [api, convKey]);

  /* ---------------------------- 附件（P2-4） ---------------------------- */

  /** 把浏览器 File 对象转成主进程可落盘的字节。 */
  const filesToBytes = async (files: File[]): Promise<Array<{ name: string; bytes: ArrayBuffer }>> => {
    const out: Array<{ name: string; bytes: ArrayBuffer }> = [];
    for (const f of files) {
      try {
        out.push({ name: f.name || 'attachment', bytes: await f.arrayBuffer() });
      } catch { /* 单个文件读失败就跳过，不影响其余 */ }
    }
    return out;
  };

  /** 加入附件（去重：同名同大小视为同一个）。 */
  const addAttachments = useCallback((list: ChatAttachment[]): void => {
    if (!list.length) return;
    setAttachments((prev) => {
      const out = [...prev];
      for (const a of list) {
        if (out.some((x) => x.path === a.path)) continue;
        out.push(a);
      }
      return out.slice(0, 8); // 与上游一致：一次最多 8 个附件
    });
  }, []);

  /** 拖拽文件进输入区。 */
  const onDrop = async (e: React.DragEvent): Promise<void> => {
    e.preventDefault();
    setDropActive(false);
    const files = Array.from(e.dataTransfer?.files ?? []);
    if (!files.length) return;
    const items = await filesToBytes(files);
    if (!items.length) { onToast('没有读到文件内容', 'err'); return; }
    const r = await api.chatAttachBytes(items);
    if (!r.ok) { onToast(r.reason ?? '附件读取失败', 'err'); return; }
    addAttachments(r.attachments);
    onToast(`已添加 ${r.attachments.length} 个附件`, 'ok');
  };

  /** 粘贴（截图工具粘贴的图片走这条路）。 */
  const onPaste = async (e: React.ClipboardEvent): Promise<void> => {
    const files = Array.from(e.clipboardData?.files ?? []);
    if (!files.length) return; // 普通文本粘贴交给 textarea 默认行为
    e.preventDefault();
    const items = await filesToBytes(files);
    if (!items.length) return;
    const r = await api.chatAttachBytes(items);
    if (!r.ok) { onToast(r.reason ?? '附件读取失败', 'err'); return; }
    addAttachments(r.attachments);
    onToast(`已添加 ${r.attachments.length} 个附件`, 'ok');
  };

  /** 系统文件选择框。 */
  const pickFiles = async (): Promise<void> => {
    try {
      const r = await api.chatPickFiles();
      if (!r.ok) { onToast(r.reason ?? '选择文件失败', 'err'); return; }
      addAttachments(r.attachments);
    } catch (err) {
      onToast((err as Error).message, 'err');
    }
  };

  /** 截图 → 直接进草稿（覆盖层「发到聊天」按钮或全局快捷键后的保存）。 */
  useEffect(() => {
    const off = api.onChatAttachmentAvailable((a) => {
      addAttachments([a]);
      onToast(`截图已加入输入框：${a.name}`, 'ok');
    });
    return off;
  }, [api, addAttachments, onToast]);

  const recall = async (m: ChatMessage): Promise<void> => {
    if (m.messageId === null) { onToast('这条消息没有 message_id，无法撤回', 'info'); return; }
    const epoch = epochRef.current;
    try {
      const r = await api.chatRecall(botId, m.messageId, convKey);
      if (epoch !== epochRef.current) return; // QA P1-E：切 Bot / 切会话后旧回包不落新界面
      if (!r.ok) { onToast(r.reason ?? '撤回失败', 'err'); return; }
      onToast('已撤回', 'ok');
      void loadMessages(botId, convKey, false);
    } catch (err) { if (epoch === epochRef.current) onToast((err as Error).message, 'err'); }
  };

  const openForward = async (resId: string): Promise<void> => {
    const seq = ++forwardSeqRef.current;
    const epoch = epochRef.current;
    const forBotId = botId;
    // 弹层关闭 / 切 Bot / 切会话后，旧回包一律丢弃（QA P1-E）
    const current = (): boolean => seq === forwardSeqRef.current
      && epoch === epochRef.current && botIdRef.current === forBotId;
    setForwardLoading(true);
    setForwardNodes(null);
    try {
      const r = await api.chatForward(forBotId, resId);
      if (!current()) return;
      if (!r.ok) { onToast(r.reason ?? '读取合并转发失败', 'err'); setForwardNodes([]); return; }
      setForwardNodes(r.nodes ?? []);
    } catch (err) {
      if (current()) onToast((err as Error).message, 'err');
    } finally {
      if (current()) setForwardLoading(false);
    }
  };

  const closeForward = (): void => { forwardSeqRef.current += 1; setForwardNodes(null); setForwardLoading(false); };

  const runSearch = async (): Promise<void> => {
    if (!searchKeyword.trim()) { setSearchResults([]); return; }
    const epoch = epochRef.current;
    const forBotId = botId;
    setSearching(true);
    try {
      // 全 Bot 范围（与界面文案一致），不限定当前会话
      const r = await api.chatSearch(forBotId, searchKeyword.trim(), undefined, 200);
      if (epoch !== epochRef.current || botIdRef.current !== forBotId) return; // QA P1-E
      setSearchResults(r.ok ? r.messages : []);
      if (!r.ok) onToast(r.reason ?? '搜索失败', 'err');
    } catch (err) { if (epoch === epochRef.current) onToast((err as Error).message, 'err'); }
    finally { if (epoch === epochRef.current) setSearching(false); }
  };

  const doClear = async (): Promise<void> => {
    const scope = confirmClear;
    setConfirmClear('');
    if (!scope) return;
    const epoch = epochRef.current;
    const forBotId = botId;
    const forConvKey = convKey;
    try {
      const r = await api.chatClear(forBotId, scope === 'current' ? forConvKey : undefined);
      if (epoch !== epochRef.current || botIdRef.current !== forBotId) return; // QA P1-E
      if (!r.ok) { onToast(r.reason ?? '清空失败', 'err'); return; }
      onToast(scope === 'all' ? '已清空该 Bot 的全部本地记录' : '已清空当前会话的本地记录', 'ok');
      void loadMessages(forBotId, forConvKey, false);
      void loadConvs(forBotId, true);
    } catch (err) { if (epoch === epochRef.current) onToast((err as Error).message, 'err'); }
  };

  /* ---------------------------- 群文件（P2-6） ---------------------------- */

  /** 只有群聊才有群文件。 */
  const isGroupConv = convKey.startsWith('group:');
  /** 当前所在目录 id（空 = 根目录）。 */
  const gfFolderId = gfStack.length ? gfStack[gfStack.length - 1].id : undefined;

  /** 读某个目录的群文件。 */
  const loadGf = useCallback(async (folderId?: string): Promise<void> => {
    if (!botId || !convKey) return;
    const seq = ++gfSeqRef.current;
    setGfLoading(true);
    setGfError('');
    try {
      const r = await api.groupFilesList(botId, convKey, folderId);
      if (seq !== gfSeqRef.current) return;
      if (!r.ok) { setGfError(r.reason ?? '读取群文件失败'); setGfItems([]); return; }
      setGfItems(r.items ?? []);
      setGfCapacity(r.capacity ?? null);
    } catch (err) {
      if (seq !== gfSeqRef.current) return;
      setGfError((err as Error).message);
    } finally {
      if (seq === gfSeqRef.current) setGfLoading(false);
    }
  }, [api, botId, convKey]);

  /** 打开群文件弹层（根目录）。 */
  const openGf = (): void => {
    if (!isGroupConv) { onToast('群文件仅支持群聊会话', 'err'); return; }
    setGfOpen(true);
    setGfStack([]);
    setGfItems([]);
    setGfCapacity(null);
    setGfError('');
    setGfNewFolder(false);
    setGfNewName('');
    setGfRenameId('');
    setGfRenameName('');
    setGfDeleteId('');
    void loadGf(undefined);
  };

  const closeGf = (): void => { gfSeqRef.current += 1; setGfOpen(false); };

  /** 进入子目录。 */
  const enterGfFolder = (item: GroupFileItem): void => {
    if (!item.isDir) return;
    setGfStack((prev) => [...prev, { id: item.id, name: item.name }]);
    void loadGf(item.id);
  };

  /** 返回上一级。 */
  const goGfUp = (): void => {
    if (gfStack.length === 0) return;
    const next = gfStack.slice(0, -1);
    setGfStack(next);
    void loadGf(next.length ? next[next.length - 1].id : undefined);
  };

  /** 上传：复用系统文件选择框（chatPickFiles），再逐个传到群文件。 */
  const uploadGf = async (): Promise<void> => {
    if (gfBusy || !botId || !convKey) return;
    setGfBusy(true);
    try {
      const picked = await api.chatPickFiles();
      if (!picked.ok) { onToast(picked.reason ?? '选择文件失败', 'err'); return; }
      if (!picked.attachments.length) return;
      const errs: string[] = [];
      for (const a of picked.attachments) {
        const r = await api.groupFilesUpload(botId, convKey, a.path, a.name, gfFolderId);
        if (!r.ok) errs.push(`${a.name}：${r.reason ?? '上传失败'}`);
      }
      if (errs.length) onToast(`上传失败：${errs.join('；')}`, 'err');
      else onToast(`已上传 ${picked.attachments.length} 个文件到群文件`, 'ok');
      void loadGf(gfFolderId);
    } catch (err) {
      onToast((err as Error).message, 'err');
    } finally {
      setGfBusy(false);
    }
  };

  /** 下载到本地。 */
  const downloadGf = async (item: GroupFileItem): Promise<void> => {
    if (gfBusy || !botId || !convKey) return;
    setGfBusy(true);
    try {
      const r = await api.groupFilesDownload(botId, convKey, item);
      if (!r.ok) { onToast(r.reason ?? '下载失败', 'err'); return; }
      onToast(`已下载到 ${r.savedPath}`, 'ok');
    } catch (err) {
      onToast((err as Error).message, 'err');
    } finally {
      setGfBusy(false);
    }
  };

  /** 新建目录。 */
  const doCreateFolder = async (): Promise<void> => {
    const name = gfNewName.trim();
    if (!name) { onToast('目录名不能为空', 'err'); return; }
    if (gfBusy || !botId || !convKey) return;
    setGfBusy(true);
    try {
      const r = await api.groupFilesCreateFolder(botId, convKey, name, gfFolderId);
      if (!r.ok) { onToast(r.reason ?? '新建目录失败', 'err'); return; }
      setGfNewFolder(false);
      setGfNewName('');
      onToast(`已新建目录「${name}」`, 'ok');
      void loadGf(gfFolderId);
    } catch (err) {
      onToast((err as Error).message, 'err');
    } finally {
      setGfBusy(false);
    }
  };

  /** 提交重命名。 */
  const doRename = async (item: GroupFileItem): Promise<void> => {
    const name = gfRenameName.trim();
    if (!name) { onToast('新名字不能为空', 'err'); return; }
    if (gfBusy || !botId || !convKey) return;
    setGfBusy(true);
    try {
      const r = await api.groupFilesRename(botId, convKey, item.id, name);
      if (!r.ok) { onToast(r.reason ?? '重命名失败', 'err'); return; }
      setGfRenameId('');
      setGfRenameName('');
      onToast('已重命名', 'ok');
      void loadGf(gfFolderId);
    } catch (err) {
      onToast((err as Error).message, 'err');
    } finally {
      setGfBusy(false);
    }
  };

  /** 确认删除（二次确认之后才走这里）。 */
  const doDelete = async (item: GroupFileItem): Promise<void> => {
    if (gfBusy || !botId || !convKey) return;
    setGfBusy(true);
    try {
      const r = await api.groupFilesDelete(botId, convKey, item.id);
      setGfDeleteId('');
      if (!r.ok) { onToast(r.reason ?? '删除失败', 'err'); return; }
      onToast(`已删除「${item.name}」`, 'ok');
      void loadGf(gfFolderId);
    } catch (err) {
      onToast((err as Error).message, 'err');
    } finally {
      setGfBusy(false);
    }
  };

  const switchBot = (next: string): void => {
    if (next === botId) return;
        epochRef.current += 1;      // 让所有在途请求失效
    convSeqRef.current += 1;
    msgSeqRef.current += 1;
    forwardSeqRef.current += 1;
    eventsSeqRef.current += 1;
    gfSeqRef.current += 1;
    setGfOpen(false);           // 群文件弹层跟着会话走，切 Bot 必须关
    setGfStack([]);
    setBotId(next);
    setConvKey('');
    setConvs([]);              // 切 Bot 立即清掉上一个 Bot 的会话（QA P1-4）
    setMessages([]);
    setAttachments([]);        // 附件跟着会话走，切 Bot 必须清
    // 一并复位所有在途 UI 状态，避免旧 Bot 的 loading / 弹层残留在新界面（QA P1-E）
    setSearchMode(false);
    setSearchResults([]);
    setSearching(false);
    setSending(false);
    setForwardNodes(null);
    setForwardLoading(false);
    setConfirmClear('');
    setReplyTo(null);
    setEventStatus({ on: false, text: '未连接' });
    // 先停旧订阅再对新 Bot 重订阅，串行化，避免两次未串行化 IPC 乱序把刚建好的新订阅停掉（QA P2-2）
    if (eventsWantedRef.current) {
      const seq = ++eventsSeqRef.current;
      void (async () => {
        try { await api.chatEventsStop(); } catch { /* ignore */ }
        await startEventsFor(next, seq);
      })();
    } else {
      void api.chatEventsStop();
    }
  };

  /* ---------------------------- 派生 ---------------------------- */
  const filteredConvs = useMemo(() => {
    const q = convSearch.trim().toLowerCase();
    if (!q) return convs;
    return convs.filter((c) => c.name.toLowerCase().includes(q) || String(c.targetId).includes(q));
  }, [convs, convSearch]);

  const currentConv = convs.find((c) => c.key === convKey) ?? null;
  const groups = filteredConvs.filter((c) => c.kind === 'group');
  const privates = filteredConvs.filter((c) => c.kind === 'private');

  const convItem = (c: ChatConversation): JSX.Element => (
    <button key={c.key} className={`chat-conv${c.key === convKey ? ' active' : ''}`}
      onClick={() => {
        epochRef.current += 1; msgSeqRef.current += 1; forwardSeqRef.current += 1;
        gfSeqRef.current += 1; setGfOpen(false); setGfStack([]);
        setConvKey(c.key); setMessages([]); setSearchMode(false); setSearchResults([]);
        setSearching(false); setSending(false); setForwardNodes(null); setForwardLoading(false);
        setReplyTo(null); setConfirmClear(''); setAttachments([]);  // 附件不跨会话
      }}>
      <span className={`chat-conv-avatar ${c.kind}`}>{c.kind === 'group' ? '群' : c.name.slice(0, 1)}</span>
        <span className="chat-conv-body">
          <span className="chat-conv-top">
            <span className="chat-conv-name">{c.name}</span>
            {unread[c.key] ? <span className="chat-conv-unread">{unread[c.key] > 99 ? '99+' : unread[c.key]}</span> : null}
            {c.lastAt ? <span className="chat-conv-time">{fmtTime(c.lastAt)}</span> : null}
          </span>
        <span className="chat-conv-last">{c.lastMessage || (c.kind === 'group' ? `群 ${c.targetId}` : `QQ ${c.targetId}`)}</span>
      </span>
    </button>
  );

  return (
    <div className="page chat-page">
      <PageHead
        eyebrow="CHAT WORKBENCH"
        title="聊天工作台"
        desc="按账号管理私聊与群聊：收发文字、回复、@、撤回、查看合并转发、搜索本地记录。消息存本地；实时接收需启用内核的「HTTP SSE 服务器」接入点。"
        actions={
          <>
            <select className="input" style={{ width: 170 }} value={botId} onChange={(e) => switchBot(e.target.value)}>
              {bots.length === 0 ? <option value="">没有 Bot</option> : null}
              {bots.map((b) => <option key={b.id} value={b.id}>{b.name}{b.uin ? `（${b.uin}）` : ''}</option>)}
            </select>
            <button className="btn btn-sm" onClick={() => { void loadConvs(botId); if (convKey) void loadMessages(botId, convKey, true); }}
              title="刷新会话与历史（会从内核补拉历史）">
              <Icon name="refresh" size={14} /> 刷新
            </button>
            <button className={`btn btn-sm${eventsWanted ? ' btn-primary' : ''}`} disabled={!botId}
              onClick={() => void toggleEvents()} title="订阅 / 停止内核实时消息事件">
              <span className={`chat-live-dot${eventStatus.on ? ' on' : ''}`} />
              {eventsWanted ? '关闭实时' : '开启实时'}
            </button>
          </>
        }
      />

      <div className="chat-statusbar">
        <Chip kind={eventStatus.on ? 'ok' : 'plain'}>{eventStatus.text}</Chip>
        <span className="tiny chat-store-hint" title={storeDir}>
          本地存储：{storeDir ? storeDir.split(/[\\/]/).slice(-2).join('/') : '—'}
        </span>
        <div className="spacer" />
        <button className="btn btn-sm btn-ghost" onClick={() => { setSearchMode((s) => !s); setSearchResults([]); setSearchKeyword(''); }}>
          <Icon name="edit" size={13} /> {searchMode ? '返回消息' : '搜索记录'}
        </button>
        <button className="btn btn-sm btn-ghost" disabled={!botId} onClick={() => setConfirmClear(convKey ? 'current' : 'all')}
          title="只清本地记录，不删内核消息"><Icon name="trash" size={13} /> 清空</button>
      </div>

      {confirmClear ? (
        <Card style={{ marginBottom: 12 }}>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <Icon name="alert" size={16} />
            <span className="strong">
              {confirmClear === 'all' ? '确认清空该 Bot 的全部本地聊天记录？' : '确认清空当前会话的本地聊天记录？'}
            </span>
            <span className="tiny">此操作不可撤销（不删除内核消息）。</span>
            <div className="spacer" />
            <button className="btn btn-sm" onClick={() => setConfirmClear('')}>取消</button>
            {confirmClear === 'current' ? (
              <button className="btn btn-sm btn-ghost" onClick={() => setConfirmClear('all')}>改为清空全部…</button>
            ) : null}
            <button className="btn btn-sm btn-primary" onClick={() => void doClear()}>确认清空</button>
          </div>
        </Card>
      ) : null}

      <div className="chat-grid">
        {/* 左：会话列表 */}
        <Card className="chat-left">
          <div className="chat-search">
            <input className="input" placeholder="搜索会话（名称 / 号）" value={convSearch}
              onChange={(e) => setConvSearch(e.target.value)} />
          </div>
          <div className="chat-conv-list">
            {loadingConvs ? <Empty icon="refresh" text="加载会话中…" /> : null}
            {!loadingConvs && filteredConvs.length === 0 ? (
              <Empty icon="chat" text="没有会话" hint="点「刷新」从内核拉取群 / 好友列表" />
            ) : null}
            {groups.length ? <div className="chat-conv-group-label">群聊 · {groups.length}</div> : null}
            {groups.map(convItem)}
            {privates.length ? <div className="chat-conv-group-label">私聊 · {privates.length}</div> : null}
            {privates.map(convItem)}
          </div>
        </Card>

        {/* 右：消息区 */}
        <Card className="chat-right">
          {!convKey && !searchMode ? (
            <Empty icon="chat" text="从左侧选一个会话" hint="选好后可以看历史、发消息、订阅实时接收" />
          ) : null}

          {searchMode ? (
            <div className="chat-search-view">
              <div className="row" style={{ gap: 8, marginBottom: 12 }}>
                <input className="input" style={{ flex: 1 }} placeholder="搜索该 Bot 的全部聊天记录（内容 / 发送者）"
                  value={searchKeyword} onChange={(e) => setSearchKeyword(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') void runSearch(); }} />
                <button className="btn btn-primary btn-sm" onClick={() => void runSearch()}>
                  {searching ? '搜索中…' : '搜索'}
                </button>
              </div>
              {searchResults.length === 0 ? (
                <Empty icon="edit" text={searchKeyword ? '没有匹配的记录' : '输入关键词搜索'}
                  hint="搜索范围是当前 Bot 的全部本地聊天记录" />
              ) : (
                <div className="chat-search-results">
                  {searchResults.map((m) => (
                    <div key={`${m.botId}:${m.convKey}:${m.id}`} className="chat-search-hit">
                      <div className="row" style={{ gap: 8 }}>
                        <Chip kind="plain">{m.kind === 'group' ? '群' : '私'}</Chip>
                        <span className="strong">{m.senderName}</span>
                        <span className="tiny">{fmtTime(m.time)}</span>
                        <span className="tiny">{m.convKey}</span>
                      </div>
                      <div className="chat-search-hit-text">{m.text}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : null}

          {!searchMode && convKey ? (
            <>
              <div className="chat-head">
                <div>
                  <div className="strong">{currentConv?.name ?? convKey}</div>
                  <div className="tiny">{currentConv?.kind === 'group' ? `群 ${currentConv.targetId}` : `QQ ${currentConv?.targetId ?? ''}`} · 本地 {messages.length} 条</div>
                </div>
                <button className="btn btn-sm btn-ghost" onClick={() => void loadMessages(botId, convKey, true)}
                  title="从内核补拉最近历史并合并去重"><Icon name="cloud" size={13} /> 补拉历史</button>
                {isGroupConv ? (
                  <button className="btn btn-sm btn-ghost" onClick={openGf}
                    title="群文件：浏览 / 上传 / 下载 / 新建目录 / 重命名 / 删除">
                    <Icon name="folder" size={13} /> 群文件
                  </button>
                ) : null}
              </div>

              <div className="chat-messages" ref={messagesRef}>
                {loadingMsgs ? <Empty icon="refresh" text="读取历史中…" /> : null}
                {!loadingMsgs && messages.length === 0 ? (
                  <Empty icon="chat" text="还没有消息"
                    hint="点「补拉历史」从内核获取，或开启实时接收等待新消息" />
                ) : null}
                {messages.map((m) => {
                  const fid = forwardIdOf(m);
                  const rl = replyLabel(m);
                  const media = mediaByMsg[m.id];
                  return (
                    <div key={m.id} className={`chat-msg${m.self ? ' self' : ''}${m.recalled ? ' recalled' : ''}`}>
                      {!m.self ? <span className="chat-msg-avatar">{m.senderName.slice(0, 1)}</span> : null}
                      <div className="chat-msg-main">
                        <div className="chat-msg-meta">
                          <span className="chat-msg-sender">{m.self ? '我' : (m.senderCard || m.senderName)}</span>
                          <span className="chat-msg-time">{fmtTime(m.time)}</span>
                        </div>
                        <div className="chat-bubble">
                          {rl ? <div className="chat-msg-reply">{rl}</div> : null}
                          {m.recalled ? <span className="chat-recalled-tag">该消息已撤回</span> : m.text}
                          {media?.images.map((src, i) => (
                            <img key={`img-${i}`} className="chat-msg-image" src={src} alt="图片"
                              loading="lazy" onClick={() => setLightbox(src)} />
                          ))}
                          {media?.audios.map((src, i) => (
                            <div key={`aud-${i}`} className="chat-audio">
                              <audio controls preload="none" src={src} />
                            </div>
                          ))}
                          {fid ? (
                            <button className="chat-forward-link" onClick={() => void openForward(fid)}>
                              查看合并转发内容 →
                            </button>
                          ) : null}
                        </div>
                        {!m.recalled ? (
                          <div className="chat-msg-actions">
                            <button onClick={() => {
                              if (m.messageId !== null) { setReplyTo(m.messageId); inputRef.current?.focus(); }
                            }} title="回复这条消息">回复</button>
                            {m.self && m.messageId !== null ? (
                              <button onClick={() => void recall(m)} title="撤回这条消息">撤回</button>
                            ) : null}
                          </div>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
              </div>

              {failedMsgs.filter((f) => f.convKey === convKey).map((f) => (
                <div key={f.id} className="chat-msg self failed">
                  <div className="chat-msg-main">
                    <div className="chat-msg-meta">
                      <span className="chat-msg-sender">我</span>
                      <span className="chat-msg-time">发送失败</span>
                    </div>
                    <div className="chat-bubble failed">
                      {f.text}
                      <div className="chat-failed-reason">{f.reason}</div>
                      <div className="chat-msg-actions">
                        <button onClick={() => void retryFailed(f)}>重试</button>
                        <button onClick={() => setFailedMsgs((prev) => prev.filter((x) => x.id !== f.id))}>丢弃</button>
                      </div>
                    </div>
                  </div>
                </div>
              ))}

              <div
                className={`chat-compose${dropActive ? ' drop-active' : ''}`}
                onDragOver={(e) => { e.preventDefault(); setDropActive(true); }}
                onDragLeave={() => setDropActive(false)}
                onDrop={(e) => { void onDrop(e); }}
              >
                {replyTo !== null ? (
                  <div className="chat-compose-tag">
                    回复 #{replyTo}
                    <button onClick={() => setReplyTo(null)} aria-label="取消回复"><Icon name="close" size={12} /></button>
                  </div>
                ) : null}
                {attachments.length > 0 ? (
                  <div className="chat-attach-list">
                    {attachments.map((a) => (
                      <span key={a.path} className={`chat-attach${a.kind === 'image' ? ' image' : ''}`}>
                        {a.kind === 'image' ? '🖼' : '📎'} {a.name}
                        <span className="tiny">（{Math.max(1, Math.round(a.size / 1024))} KB）</span>
                        <button onClick={() => setAttachments((prev) => prev.filter((x) => x.path !== a.path))}
                          aria-label={`移除附件 ${a.name}`}><Icon name="close" size={11} /></button>
                      </span>
                    ))}
                  </div>
                ) : null}
                <div className="chat-compose-row">
                  <input className="input chat-at-input" placeholder="@QQ" value={atUserId}
                    onChange={(e) => setAtUserId(e.target.value.replace(/\D/g, ''))}
                    title="可选：填写要 @ 的 QQ 号（群聊有效）" />
                  <textarea ref={inputRef} className="input chat-input"
                    placeholder="输入消息…（Enter 发送，Shift+Enter 换行；可拖拽/粘贴图片与文件）"
                    value={input} onChange={(e) => setInput(e.target.value)}
                    onPaste={(e) => { void onPaste(e); }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void send(); }
                    }} />
                  <button className="btn btn-sm btn-ghost" onClick={() => void pickFiles()}
                    title="选择文件（图片会作为图片发送，其余作为文件上传）">
                    <Icon name="paperclip" size={14} />
                  </button>
                  <button className="btn btn-primary chat-send-btn" disabled={sending || (!input.trim() && attachments.length === 0)}
                    onClick={() => void send()}>
                    <Icon name="send" size={15} /> {sending ? '发送中' : '发送'}
                  </button>
                </div>
                <div className="tiny chat-compose-hint">
                  截图：按 Ctrl+Alt+S 唤起框选，完成后点「发到聊天」即插入输入框（也可直接把图片拖进来）。
                </div>
              </div>
            </>
          ) : null}
        </Card>
      </div>

      {lightbox ? (
        <div className="chat-modal-mask" onClick={() => setLightbox(null)}>
          <img className="chat-lightbox" src={lightbox} alt="图片"
            onClick={(e) => e.stopPropagation()} />
        </div>
      ) : null}

      {forwardLoading || forwardNodes !== null ? (
        <div className="chat-modal-mask" onClick={closeForward}>
          <div className="chat-modal" onClick={(e) => e.stopPropagation()}>
            <div className="row" style={{ justifyContent: 'space-between', marginBottom: 12 }}>
              <span className="strong">合并转发内容</span>
              <button className="btn btn-ghost btn-icon btn-sm" onClick={closeForward}
                aria-label="关闭"><Icon name="close" size={15} /></button>
            </div>
            {forwardLoading ? <Empty icon="refresh" text="读取中…" /> : null}
            {!forwardLoading && forwardNodes && forwardNodes.length === 0 ? (
              <Empty icon="chat" text="没有解析到转发节点" hint="内核返回的格式可能不同" />
            ) : null}
            <div className="chat-forward-list">
              {(forwardNodes ?? []).map((n, i) => (
                <div key={`${n.userId}:${n.time}:${i}`} className="chat-forward-node">
                  <div className="row" style={{ gap: 8 }}>
                    <span className="strong">{n.senderName || `QQ ${n.userId}`}</span>
                    <span className="tiny">{fmtTime(n.time)}</span>
                  </div>
                  <div className="chat-forward-text">{n.text}</div>
                </div>
              ))}
            </div>
          </div>
        </div>
      ) : null}

      {/* ---- 群文件（P2-6） ---- */}
      {gfOpen ? (
        <div className="chat-modal-mask" onClick={closeGf}>
          <div className="chat-modal chat-gf-modal" onClick={(e) => e.stopPropagation()}>
            <div className="row" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
              <span className="strong">群文件{currentConv?.name ? ` · ${currentConv.name}` : ''}</span>
              <button className="btn btn-ghost btn-icon btn-sm" onClick={closeGf}
                aria-label="关闭"><Icon name="close" size={15} /></button>
            </div>

            <div className="row" style={{ gap: 8, marginBottom: 10 }}>
              <button className="btn btn-sm" disabled={gfStack.length === 0 || gfLoading}
                onClick={() => void goGfUp()} title="返回上一级">
                <Icon name="left" size={13} /> 上一级
              </button>
              <span className="tiny chat-gf-path">
                /{gfStack.length ? gfStack.map((s) => s.name).join(' / ') : '根目录'}
              </span>
              <div className="spacer" />
              <button className="btn btn-sm" disabled={gfBusy} onClick={() => void uploadGf()}
                title="从本机选择文件上传到群文件">
                <Icon name="paperclip" size={13} /> 上传
              </button>
              <button className="btn btn-sm" disabled={gfBusy}
                onClick={() => { setGfNewFolder(true); setGfNewName(''); }}>
                <Icon name="plus" size={13} /> 新建目录
              </button>
              <button className="btn btn-sm btn-ghost" disabled={gfLoading}
                onClick={() => void loadGf(gfFolderId)} title="刷新">
                <Icon name="refresh" size={13} />
              </button>
            </div>

            {gfNewFolder ? (
              <div className="row" style={{ gap: 8, marginBottom: 8 }}>
                <input className="input" style={{ flex: 1 }} placeholder="新目录名称" value={gfNewName}
                  autoFocus onChange={(e) => setGfNewName(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') void doCreateFolder(); }} />
                <button className="btn btn-sm btn-primary" disabled={gfBusy} onClick={() => void doCreateFolder()}>创建</button>
                <button className="btn btn-sm" onClick={() => { setGfNewFolder(false); setGfNewName(''); }}>取消</button>
              </div>
            ) : null}

            {gfError ? <div className="chat-gf-error">{gfError}</div> : null}

            <div className="chat-gf-list">
              {gfLoading ? <Empty icon="refresh" text="读取群文件中…" /> : null}
              {!gfLoading && gfItems.length === 0 ? (
                <Empty icon="folder" text="这个目录是空的" hint="点「上传」把本机文件放进来" />
              ) : null}
              {gfItems.map((it) => (
                <div key={it.id} className="chat-gf-item">
                  {gfRenameId === it.id ? (
                    <div className="row" style={{ gap: 8, flex: 1 }}>
                      <input className="input" style={{ flex: 1 }} value={gfRenameName} autoFocus
                        onChange={(e) => setGfRenameName(e.target.value)}
                        onKeyDown={(e) => { if (e.key === 'Enter') void doRename(it); }} />
                      <button className="btn btn-sm btn-primary" disabled={gfBusy} onClick={() => void doRename(it)}>保存</button>
                      <button className="btn btn-sm" onClick={() => { setGfRenameId(''); setGfRenameName(''); }}>取消</button>
                    </div>
                  ) : (
                    <>
                      <button className="chat-gf-name" title={it.isDir ? '进入目录' : it.name}
                        onClick={() => enterGfFolder(it)}>
                        <Icon name={it.isDir ? 'folder' : 'box'} size={14} /> {it.name}
                      </button>
                      <span className="tiny chat-gf-size">{it.isDir ? '目录' : fmtSize(it.size)}</span>
                      {gfDeleteId === it.id ? (
                        <span className="row" style={{ gap: 6 }}>
                          <span className="tiny">确认删除「{it.name}」？</span>
                          <button className="btn btn-sm btn-primary" disabled={gfBusy} onClick={() => void doDelete(it)}>确认删除</button>
                          <button className="btn btn-sm" onClick={() => setGfDeleteId('')}>取消</button>
                        </span>
                      ) : (
                        <span className="row" style={{ gap: 6 }}>
                          {it.isDir ? null : (
                            <button className="btn btn-sm btn-ghost" disabled={gfBusy} onClick={() => void downloadGf(it)}>下载</button>
                          )}
                          <button className="btn btn-sm btn-ghost"
                            onClick={() => { setGfRenameId(it.id); setGfRenameName(it.name); }}>重命名</button>
                          <button className="btn btn-sm btn-ghost" onClick={() => setGfDeleteId(it.id)}>删除</button>
                        </span>
                      )}
                    </>
                  )}
                </div>
              ))}
            </div>

            <div className="tiny chat-gf-foot">
              {gfCapacity
                ? `已用 ${fmtSize(gfCapacity.used ?? 0)} / 总量 ${fmtSize(gfCapacity.total ?? 0)}`
                : '容量信息不可用（内核未提供）'}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
