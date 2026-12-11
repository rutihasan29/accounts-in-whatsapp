const path = require('path');
const fs = require('fs');

let MessageMedia = null;
try {
  ({ MessageMedia } = require('whatsapp-web.js'));
} catch {}

const sentWelcomeDemoMsgIds = new Set();
const activeWelcomeDemoChats = new Set();
const activeSendingLocks = new Set();

const DEFAULT_WELCOME_MESSAGES = [
  {
    type: 'text',
    text: 'ডেমোগুলো শুনে দেখুন'
  },
  {
    type: 'audio',
    filename: 'jinnat.mp3',
    filePath: path.join(__dirname, '..', 'jinnat.mp3')
  },
  {
    type: 'audio',
    filename: 'voice1.mp3',
    filePath: path.join(__dirname, '..', 'voice1.mp3')
  },
  {
    type: 'link',
    url: 'https://www.youtube.com/watch?v=7w0kthHSFUM',
    text: 'https://www.youtube.com/watch?v=7w0kthHSFUM'
  },
  {
    type: 'text',
    text: 'আমরা বাংলাদেশের একমাত্র ভয়েস সার্ভিস যেটা ২৪ ঘণ্টা একটিভ পাবেন'
  },
  {
    type: 'text',
    text: 'ভয়েস লাগলেই এখন হোয়াটসঅ্যাপে স্ক্রিপ্ট পাঠিয়ে দেবেন, ১০-১৫ মিনিটের মধ্যে ভয়েস পেয়ে যাবেন'
  },
  {
    type: 'text',
    text: 'কোনো অগ্রিম পেমেন্ট করতে হবে না, প্রতিদিন রাত ১২ টার মধ্যে প্রতিদিনের পেমেন্ট ক্লিয়ার করলেই চলবে'
  },
  {
    type: 'text',
    text: 'উপরের স্যাম্পলগুলো শুনে দেখুন, তারপর বিস্তারিত কথা হবে ইন শা আল্লাহ'
  }
];

function getWelcomeMessages() {
  const customConfigPath = path.join(__dirname, '..', 'welcome_messages.json');
  if (fs.existsSync(customConfigPath)) {
    try {
      const data = JSON.parse(fs.readFileSync(customConfigPath, 'utf8'));
      if (Array.isArray(data) && data.length > 0) {
        return data;
      }
    } catch (err) {
      console.warn('[WELCOME_DEMO] Failed to parse welcome_messages.json, using defaults:', err.message);
    }
  }
  return DEFAULT_WELCOME_MESSAGES;
}

function resolveAssetPath(filename, customPath) {
  if (customPath && fs.existsSync(customPath)) return customPath;
  if (!filename) return null;
  const candidates = [
    path.join(__dirname, '..', filename),
    path.join(process.cwd(), filename),
    path.join('D:/munnisoft-v2', filename),
    path.join('D:/munnisoft', filename)
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

function sleep(ms) {
  if (!ms || ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Generates a randomized integer delay (in ms) between minMs and maxMs inclusive.
 */
function getRandomDelayMs(minMs, maxMs, randomFn = Math.random) {
  const min = Math.max(0, Math.round(minMs));
  const max = Math.max(min, Math.round(maxMs));
  if (min === max) return min;
  return Math.floor(min + randomFn() * (max - min + 1));
}

/**
 * Computes anti-ban pacing delay range [minMs, maxMs] for a welcome sequence message.
 * Initial pre-reply delay uses a compact range (800-1800ms) for fast first response.
 */
function computeWelcomeDelayRange(type, delayMs = 1500, isInitial = false) {
  if (!delayMs || delayMs <= 0) return [0, 0];
  if (isInitial) {
    return [800, 1800];
  }
  if (type === 'audio' || type === 'link' || type === 'image') {
    return [Math.max(delayMs + 1000, 2500), Math.max(delayMs + 3000, 4500)];
  }
  return [Math.max(delayMs, 1500), Math.max(delayMs + 1700, 3200)];
}

async function sendWithTimeout(promise, timeoutMs = 25000) {
  let timer;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('SEND_MSG_TIMEOUT')), timeoutMs);
  });
  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    clearTimeout(timer);
  }
}

async function sendWelcomeDemo({
  client,
  targetChat,
  db = null,
  phone = null,
  messages = null,
  delayMs = 1500,
  force = false,
  MediaClass = MessageMedia,
  randomFn = Math.random,
  sleepFn = sleep
}) {
  if (!client || typeof client.sendMessage !== 'function' || !targetChat) {
    return { success: false, error: 'INVALID_CLIENT_OR_TARGET' };
  }

  // Guard against duplicate welcome demo sends to the same lead (unless force = true)
  if (!force && db && phone) {
    try {
      const row = db.prepare('SELECT welcome_sent FROM leads WHERE phone_number = ?').get(phone);
      if (row && row.welcome_sent === 1) {
        console.log(`[WELCOME_DEMO] Welcome demo already sent to +${phone}. Skipping.`);
        return { success: false, reason: 'ALREADY_SENT' };
      }
    } catch {}
  }

  const cleanTarget = targetChat ? String(targetChat).replace(/\D/g, '') : '';
  const cleanP = phone ? String(phone).replace(/\D/g, '') : '';
  const lockKey = cleanTarget || cleanP || targetChat;

  // Prevent concurrent duplicate executions for the same chat
  if (lockKey && activeSendingLocks.has(lockKey) && !force) {
    console.log(`[WELCOME_DEMO] Welcome demo send already in progress for ${lockKey}. Skipping concurrent invocation.`);
    return { success: false, reason: 'ALREADY_IN_PROGRESS' };
  }
  if (lockKey) activeSendingLocks.add(lockKey);

  const msgList = messages || getWelcomeMessages();
  console.log(`[WELCOME_DEMO] Sending welcome demo sequence (${msgList.length} messages) to ${targetChat} with strict delivery ordering...`);
  const sentResults = [];

  if (cleanTarget) activeWelcomeDemoChats.add(cleanTarget);
  if (cleanP) activeWelcomeDemoChats.add(cleanP);
  if (targetChat) activeWelcomeDemoChats.add(targetChat);

  try {
    if (delayMs > 0) {
      const [initMin, initMax] = computeWelcomeDelayRange('initial', delayMs, true);
      await sleepFn(getRandomDelayMs(initMin, initMax, randomFn));
    }

    for (let i = 0; i < msgList.length; i++) {
      const item = msgList[i];
      try {
        if (item.type === 'text') {
          const res = await sendWithTimeout(client.sendMessage(targetChat, item.text, {
            waitUntilMsgSent: true
          }));
          if (res?.id?._serialized) sentWelcomeDemoMsgIds.add(res.id._serialized);
          if (res?.id?.id) sentWelcomeDemoMsgIds.add(res.id.id);
          sentResults.push({ type: 'text', res });
        } else if (item.type === 'audio') {
          let resolvedPath = resolveAssetPath(item.filename, item.filePath);
          // Prefer .mp3 version if available for fast, reliable WhatsApp delivery
          if (resolvedPath && resolvedPath.endsWith('.wav')) {
            const mp3Candidate = resolvedPath.replace(/\.wav$/, '.mp3');
            if (fs.existsSync(mp3Candidate)) {
              resolvedPath = mp3Candidate;
            }
          }
          if (resolvedPath && fs.existsSync(resolvedPath)) {
            let media;
            if (MediaClass && typeof MediaClass.fromFilePath === 'function') {
              media = MediaClass.fromFilePath(resolvedPath);
            } else {
              const b64data = fs.readFileSync(resolvedPath, { encoding: 'base64' });
              const ext = path.extname(resolvedPath).toLowerCase();
              const mimeType = ext === '.mp3' ? 'audio/mpeg' : (ext === '.wav' ? 'audio/wav' : 'audio/ogg');
              media = {
                mimetype: mimeType,
                data: b64data,
                filename: path.basename(resolvedPath)
              };
            }

            let sentMediaRes = null;
            try {
              // Send as playable audio file (NOT voice recording / PTT, NOT generic document)
              // with waitUntilMsgSent: true to ensure media upload completes before next message
              sentMediaRes = await sendWithTimeout(client.sendMessage(targetChat, media, {
                sendAudioAsVoice: false,
                sendMediaAsDocument: false,
                waitUntilMsgSent: true
              }));
              if (sentMediaRes?.id?._serialized) {
                sentWelcomeDemoMsgIds.add(sentMediaRes.id._serialized);
                if (typeof sentMediaRes.id._serialized === 'string' && sentMediaRes.id._serialized.includes('_')) {
                  sentWelcomeDemoMsgIds.add(sentMediaRes.id._serialized.split('_').pop());
                }
              }
              if (sentMediaRes?.id?.id) {
                sentWelcomeDemoMsgIds.add(sentMediaRes.id.id);
              }
            } catch (audioErr) {
              console.error(`[WELCOME_DEMO] Error sending audio for ${path.basename(resolvedPath)}:`, audioErr.message);
            }
            sentResults.push({ type: 'audio', res: sentMediaRes });
          } else {
            console.warn(`[WELCOME_DEMO] Audio file not found for: ${item.filename || item.filePath}`);
          }
        } else if (item.type === 'image') {
          let resolvedImgPath = resolveAssetPath(item.filename, item.filePath);
          if (!resolvedImgPath || !fs.existsSync(resolvedImgPath)) {
            resolvedImgPath = resolveAssetPath('sample_7w0kthHSFUM.jpg');
          }
          let media = null;
          if (resolvedImgPath && fs.existsSync(resolvedImgPath)) {
            if (MediaClass && typeof MediaClass.fromFilePath === 'function') {
              media = MediaClass.fromFilePath(resolvedImgPath);
            } else {
              const b64data = fs.readFileSync(resolvedImgPath, { encoding: 'base64' });
              media = {
                mimetype: 'image/jpeg',
                data: b64data,
                filename: path.basename(resolvedImgPath)
              };
            }
          }
          const caption = item.caption || item.text || item.url || '';
          let sentImgRes = null;
          if (media) {
            sentImgRes = await sendWithTimeout(client.sendMessage(targetChat, media, {
              caption,
              waitUntilMsgSent: true
            }));
          } else {
            sentImgRes = await sendWithTimeout(client.sendMessage(targetChat, caption, {
              linkPreview: true,
              waitUntilMsgSent: true
            }));
          }
          if (sentImgRes?.id?._serialized) sentWelcomeDemoMsgIds.add(sentImgRes.id._serialized);
          if (sentImgRes?.id?.id) sentWelcomeDemoMsgIds.add(sentImgRes.id.id);
          sentResults.push({ type: 'image', res: sentImgRes });
        } else if (item.type === 'link') {
          const contentToSend = item.text || item.url;
          const res = await sendWithTimeout(client.sendMessage(targetChat, contentToSend, {
            linkPreview: true,
            waitUntilMsgSent: true
          }));
          if (res?.id?._serialized) sentWelcomeDemoMsgIds.add(res.id._serialized);
          if (res?.id?.id) sentWelcomeDemoMsgIds.add(res.id.id);
          sentResults.push({ type: 'link', res });
        }
      } catch (sendErr) {
        console.error(`[WELCOME_DEMO] Error sending message ${i + 1} (${item.type}):`, sendErr.message);
      }

      // Enforce randomized anti-ban pacing between sequential messages to maintain human-like cadence
      if (delayMs > 0 && i < msgList.length - 1) {
        const [minWait, maxWait] = computeWelcomeDelayRange(item.type, delayMs, false);
        const waitTime = getRandomDelayMs(minWait, maxWait, randomFn);
        await sleepFn(waitTime);
      }
    }
  } finally {
    if (lockKey) activeSendingLocks.delete(lockKey);
  }

  // Mark welcome demo as sent in DB
  if (db && phone) {
    try {
      db.prepare('UPDATE leads SET welcome_sent = 1 WHERE phone_number = ?').run(phone);
    } catch {}
  }

  // Keep target protected in activeWelcomeDemoChats for 2 minutes to guard against delayed message_create events
  setTimeout(() => {
    if (cleanTarget) activeWelcomeDemoChats.delete(cleanTarget);
    if (cleanP) activeWelcomeDemoChats.delete(cleanP);
    if (targetChat) activeWelcomeDemoChats.delete(targetChat);
  }, 120000).unref?.();

  return { success: true, count: sentResults.length };
}

module.exports = {
  DEFAULT_WELCOME_MESSAGES,
  getWelcomeMessages,
  sendWelcomeDemo,
  sentWelcomeDemoMsgIds,
  activeWelcomeDemoChats,
  activeSendingLocks,
  resolveAssetPath,
  sleep,
  getRandomDelayMs,
  computeWelcomeDelayRange
};
