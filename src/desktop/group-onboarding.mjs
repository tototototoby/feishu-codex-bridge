import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { DEFAULT_CHAT_MODEL, DEFAULT_CHAT_REASONING_EFFORT } from '../settings.mjs';
import { AppToolsMcpClient } from './app-tools-client.mjs';
import { discoverAppToolsEndpoint } from './app-tools-endpoint.mjs';
import { loadSupplementalGroupBindings } from './supplemental-group-binding.mjs';

const joinEvent = 'im.chat.member.bot.added_v1';
const chatIdPattern = /^oc_[a-f0-9]{32}$/;
const openIdPattern = /^ou_[A-Za-z0-9_-]{8,128}$/;
const threadIdPattern = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const welcome = '我已待命，这个群有自己的 Codex 会话。群里的同事都可以 @我 发起任务，进度和结果会回在对应消息下。';
const ownerWelcome = '我已待命，这个群有自己的 Codex 会话。把我拉进群的同事可以 @我 发起任务，进度和结果会回在对应消息下。';
const bootstrap = '这是一个刚为飞书群准备的独立会话。请只回复“已就绪”，等待桥接转入真实任务。当前初始化无需调用工具、读取文件或发送消息。';

const json = value => `${JSON.stringify(value, null, 2)}\n`;
const parse = bytes => JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, ''));
const hash = value => createHash('sha256').update(value).digest('hex');
const toolData = response => response?.structuredContent ?? response?.parsedContent?.find(block => block.parsed)?.parsed;

async function readOptional(path) {
  try {
    const stat = await lstat(path);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 4 * 1024 * 1024) throw Error('unsafe-file');
    return await readFile(path);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

async function atomicReplace(file, value, expected) {
  const temp = `${file}.${randomUUID()}.tmp`;
  await writeFile(temp, json(value), { flag: 'wx', mode: 0o600 });
  try {
    const actual = await readOptional(file);
    if (expected === null ? actual !== null : !actual?.equals(expected)) throw Error('file-changed');
    await rename(temp, file);
  } finally {
    await unlink(temp).catch(() => {});
  }
}

async function requireDirectory(path) {
  await mkdir(path, { recursive: true, mode: 0o700 });
  const stat = await lstat(path);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error('unsafe-directory');
}

async function writeControlOnce(path, value, volatileKey) {
  const existing = await readOptional(path);
  if (!existing) {
    await writeFile(path, json(value), { flag:'wx', mode:0o600 });
    return;
  }
  const saved = parse(existing);
  if (volatileKey) saved[volatileKey] = value[volatileKey];
  if (json(saved) !== json(value)) throw Error('existing-group-control-conflict');
}

function verifiedInvite(event, appId, ownerId) {
  const time = Number(event?.create_time);
  const now = Date.now();
  return event?.schema === '2.0' && event.event_type === joinEvent && event.app_id === appId &&
    openIdPattern.test(ownerId ?? '') && event.operator_id?.open_id === ownerId && event.external === false &&
    chatIdPattern.test(event.chat_id ?? '') && typeof event.tenant_key === 'string' && event.tenant_key.length > 0 &&
    event.operator_tenant_key === event.tenant_key && typeof event.event_id === 'string' && event.event_id.length > 0 &&
    Number.isSafeInteger(time) && time >= now - 10 * 60_000 && time <= now + 30_000;
}

function groupTitle(name, groupId) {
  const label = typeof name === 'string' ? name.replace(/[\p{C}\s]+/gu, ' ').trim() : '';
  return `飞书群 · ${Array.from(label || '新群').slice(0, 42).join('')} · ${groupId.slice(-8)}`;
}

async function verifyGroup(channel, groupId, tenantKey) {
  const response = await channel.rawClient.im.v1.chat.get({ path: { chat_id: groupId } });
  const chat = response?.data;
  if (response?.code !== 0 || chat?.tenant_key !== tenantKey || chat.external !== false || chat.chat_status !== 'normal' ||
      !['group','topic'].includes(chat.chat_mode)) throw Error('group-verification-failed');
  await verifyMembership(channel, groupId);
  return chat;
}

async function verifyMembership(channel, groupId) {
  let pageToken;
  for (let page = 0; page < 20; page++) {
    const response = await channel.rawClient.im.v1.chat.list({ params:{ page_size:100, page_token:pageToken } });
    if (response?.code !== 0 || !Array.isArray(response.data?.items)) break;
    if (response.data.items.some(item => item.chat_id === groupId)) return;
    const next = response.data.page_token;
    if (!response.data.has_more || !next || next === pageToken) break;
    pageToken = next;
  }
  throw Error('bot-membership-unverified');
}

async function connectDesktop(anchorControlPath, anchorThreadId) {
  const source = await readOptional(anchorControlPath);
  const control = source && parse(source);
  if (!threadIdPattern.test(anchorThreadId ?? '') || control?.threadId !== anchorThreadId || control.mode !== 'steer') throw Error('anchor-unavailable');
  const endpoint = await discoverAppToolsEndpoint({ control, anchorThreadId });
  if (!endpoint?.pipePath) throw Error('endpoint-unavailable');
  const desktop = { serverPath: control.serverPath, nodePath: control.nodePath, pipePath: endpoint.pipePath };
  return { desktop, client: new AppToolsMcpClient({ ...desktop, threadId: anchorThreadId, timeoutMs: 20_000 }) };
}

async function verifyThread(client, threadId) {
  const result = await client.readThread({ threadId, hostId:'local', turnLimit:1, includeOutputs:false, maxOutputCharsPerItem:0 });
  const thread = toolData(result)?.thread;
  if (result?.isError || thread?.id !== threadId || thread.hostId !== 'local' || thread.kind !== 'codex') throw Error('thread-verification-failed');
  return thread;
}

/** Runs on the existing Feishu channel; a callback queues work and returns immediately. */
export function installGroupOnboarding({ channel, runtime, registryPath, anchorControlPath, anchorThreadId,
  identityReady, isOwnerVerified, logger = () => {} }) {
  if (process.env.FEISHU_CODEX_AUTO_GROUP_ONBOARDING !== '1') return async () => {};
  const appId = channel?.opts?.appId;
  if (typeof channel?.onRawEvent !== 'function') throw Error('group-onboarding-event-hook-unavailable');
  let tail = Promise.resolve();
  let closed = false;
  const queued = new Set();
  const log = (event, fields) => { try { logger({ event, ...fields }); } catch {} };
  const unsubscribe = channel.onRawEvent(joinEvent, event => {
    if (closed || event?.app_id !== appId || !chatIdPattern.test(event?.chat_id ?? '') ||
        queued.has(event.chat_id) || queued.size >= 32) return;
    const groupId = event.chat_id;
    queued.add(groupId);
    tail = tail.then(() => onboard(event)).catch(error => {
      const reason = /^[a-z-]{3,60}$/.test(error?.message ?? '') ? error.message : 'operation-failed';
      log('failed', { groupId, reason });
    }).finally(() => queued.delete(groupId));
  });

  async function onboard(event) {
    await identityReady;
    await runtime.initialize();
    const ownerId = runtime.botOwnerId;
    const groupId = event.chat_id;
    const anchorId = typeof anchorThreadId === 'function' ? anchorThreadId() : anchorThreadId;
    const authorized = () => !closed && isOwnerVerified?.() === true && runtime.botOwnerId === ownerId &&
      runtime.validChannel() && !runtime.failClosed && verifiedInvite(event, appId, ownerId);
    if (!authorized() || !threadIdPattern.test(anchorId ?? '') || runtime.reservedGroupIds.includes(groupId)) return;

    const savedRegistry = await readOptional(registryPath);
    const reservedThreadIds = [...new Set([...runtime.reservedThreadIds, anchorId])];
    const registry = savedRegistry ? parse(savedRegistry) : {
      schemaVersion: 1, enabled: true, appId, ownerOpenId: ownerId, reservedThreadIds, groups: [],
    };
    if (registry.schemaVersion !== 1 || registry.enabled !== true || registry.appId !== appId ||
        registry.ownerOpenId !== ownerId || !Array.isArray(registry.groups) || !Array.isArray(registry.reservedThreadIds)) throw Error('registry-unavailable');
    const existing = registry.groups.find(entry => entry.groupId === groupId);
    if (existing && existing.onboarding !== 'owner-invited') return;

    const base = join(resolve(dirname(registryPath)), 'onboarded-groups');
    await requireDirectory(base);
    const dir = join(base, groupId);
    await requireDirectory(dir);
    const journal = join(dir, 'onboarding.json');
    let journalBytes = await readOptional(journal);
    let receipt = journalBytes && parse(journalBytes);
    if (receipt && (receipt.version !== 1 || receipt.appId !== appId || receipt.ownerId !== ownerId ||
        receipt.groupId !== groupId || receipt.tenantKey !== event.tenant_key)) throw Error('onboarding-record-mismatch');
    if (receipt && ['creating','sending','sent'].includes(receipt.state)) return;
    if (receipt && receipt.state !== 'created') throw Error('onboarding-record-invalid');
    if (existing && (!receipt || existing.threadId !== receipt.threadId)) return;
    if (!existing && runtime.isKnownGroup(groupId)) return;

    const chat = await verifyGroup(channel, groupId, event.tenant_key);
    const { client, desktop } = await connectDesktop(anchorControlPath, anchorId);
    try {
      if (!receipt) {
        const tools = await client.listTools();
        const create = tools.find(tool => /(?:^|__)create_thread$/.test(tool.name));
        if (!create) throw Error('create-tool-unavailable');
        if (!authorized()) return;
        receipt = { version:1, state:'creating', appId, ownerId, groupId, tenantKey:event.tenant_key,
          eventId:event.event_id, approvedAt:new Date().toISOString(), title:groupTitle(chat.name, groupId) };
        // Persist before submission. A timeout may leave a real chat behind.
        await writeFile(journal, json(receipt), { flag:'wx', mode:0o600 });
        journalBytes = Buffer.from(json(receipt));
        const result = await client.callTool(create.name, {
          title:receipt.title, prompt:bootstrap, model:DEFAULT_CHAT_MODEL, thinking:DEFAULT_CHAT_REASONING_EFFORT,
          target:{ type:'projectless', directoryName:`feishu-${groupId}` },
        });
        const data = toolData(result);
        if (result?.isError || !threadIdPattern.test(data?.threadId ?? '') || data.hostId !== 'local') {
          log('creation-unconfirmed', { groupId });
          return;
        }
        receipt = { ...receipt, state:'created', threadId:data.threadId, effectiveFrom:new Date().toISOString() };
        await atomicReplace(journal, receipt, journalBytes);
        journalBytes = Buffer.from(json(receipt));
      }

      const threadId = receipt.threadId;
      if (!threadIdPattern.test(threadId ?? '') || reservedThreadIds.includes(threadId) ||
          registry.groups.some(entry => entry.groupId !== groupId && entry.threadId === threadId)) throw Error('thread-receipt-invalid');
      const thread = await verifyThread(client, threadId);
      await verifyMembership(channel, groupId);
      if (!authorized()) return;
      const recorderControlPath = existing?.recorderControlPath ?? join(dir,'group-control.json');
      const savedRecorder = await readOptional(recorderControlPath);
      // Keep the authorization already written by an older, interrupted onboarding.
      const ownerOnly = savedRecorder && parse(savedRecorder)?.trustedMemberTasks?.allowedSenderMode === 'owner_only';
      if (!existing) {
        const groupWorkspace = join(dir,'workspace');
        const dataDir = join(dir,'history');
        await requireDirectory(groupWorkspace);
        await requireDirectory(dataDir);
        const effectiveFrom = receipt.effectiveFrom;
        const entry = { groupId, groupName:receipt.title, appId, ownerOpenId:ownerId, threadId, anchorThreadId:anchorId,
          onboarding:'owner-invited', approvedAt:receipt.approvedAt, effectiveFrom, groupWorkspace, dataDir,
          recorderControlPath, controlPath:join(dir,'group-desktop-control.json'),
          statePath:join(dir,'group-desktop-state.json'), mediaStatePath:join(dir,'group-media-outbox.json') };
        if (typeof thread.cwd === 'string') entry.nativeTargetWorkspace = thread.cwd;
        await writeControlOnce(entry.recorderControlPath, { schemaVersion:1, enabled:true, groupId,
          groupName:entry.groupName, ownerOpenId:ownerId, botAppId:appId, groupWorkspace, dataDir,
          historyIdentity:'user', requireMention:true, respondToOwnerOnly:Boolean(ownerOnly), groupModel:DEFAULT_CHAT_MODEL,
          groupReasoningEffort:DEFAULT_CHAT_REASONING_EFFORT, taskReplyMode:'long_tasks_in_thread',
          trustedMemberTasks:{ enabled:true, allowedSenderMode:ownerOnly?'owner_only':'all_group_members', allowedSenderOpenIds:[], groupId,
            appId, desktopThreadId:threadId, approvedAt:entry.approvedAt, effectiveFrom },
        });
        await writeControlOnce(entry.controlPath, { ...desktop, threadId, mode:'steer', notifyCompletion:false,
          presentationMode:'streaming-body', completionNoticeMode:'mention_requester',
          completionNoticeEnabledAt:effectiveFrom, taskReplyMode:'long_tasks_in_thread',
        }, 'pipePath');
        const proposed = { ...registry, groups:[...registry.groups, entry] };
        const candidate = `${registryPath}.${randomUUID()}.candidate`;
        await writeFile(candidate, json(proposed), { flag:'wx', mode:0o600 });
        try {
          await loadSupplementalGroupBindings({ registryPath:candidate, botAppId:appId, botOwnerId:ownerId,
            reservedGroupIds:runtime.reservedGroupIds, reservedThreadIds });
          if (!authorized()) return;
          const actual = await readOptional(registryPath);
          if (savedRegistry === null ? actual !== null : !actual?.equals(savedRegistry)) throw Error('registry-changed');
          await rename(candidate, registryPath);
        } finally { await unlink(candidate).catch(() => {}); }
      }
      if (!await runtime.activateRegisteredGroup(groupId) || !authorized()) throw Error('runtime-not-ready');
      log('ready', { groupId, threadId });
      receipt = { ...receipt, state:'sending' };
      await atomicReplace(journal, receipt, journalBytes);
      journalBytes = Buffer.from(json(receipt));
      const text = ownerOnly ? ownerWelcome : welcome;
      const result = await channel.rawClient.im.v1.message.create({ params:{ receive_id_type:'chat_id' }, data:{
        receive_id:groupId, msg_type:'text', content:JSON.stringify({text}),
        uuid:`group-ready-${hash(`${appId}/${groupId}`).slice(0,32)}`,
      } });
      const messageId = result?.data?.message_id;
      if (result?.code !== 0 || !/^om_[A-Za-z0-9_-]+$/.test(messageId ?? '')) {
        log('welcome-unconfirmed', { groupId });
        return;
      }
      receipt = {...receipt,state:'sent',messageId};
      await atomicReplace(journal, receipt, journalBytes);
      journalBytes = Buffer.from(json(receipt));
      let verified = false;
      try {
        const messages = await channel.fetchRawMessage(messageId);
        const delivered = messages?.find(message => message.message_id === messageId);
        verified = delivered?.chat_id === groupId && delivered.sender?.id === appId && delivered.sender?.sender_type === 'app' &&
          delivered.msg_type === 'text' && JSON.parse(delivered.body?.content ?? 'null')?.text === text;
      } catch {}
      await atomicReplace(journal, {...receipt,readbackVerified:verified}, journalBytes);
      log('welcome-sent', { groupId, messageId });
    } finally { await client.close(); }
  }

  log('listening', {});
  return async () => { closed = true; unsubscribe(); await tail; };
}
