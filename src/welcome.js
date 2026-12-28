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
    type: 'text',
    text: 'ভিডিও এডিট ডেমো দেখুন (গ্রিন স্ক্রিন প্রেজেন্টার সহ)'
  },
  {
    type: 'link',
    url: 'https://www.facebook.com/reel/1353474032864343/',
    text: 'https://www.facebook.com/reel/1353474032864343/'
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
 * Initial pre-reply delay uses a compact random range (400-1100ms) for snappy first response.
 */
function computeWelcomeDelayRange(type, delayMs = 700, isInitial = false) {
  if (!delayMs || delayMs <= 0) return [0, 0];
  if (isInitial) {
    return [400, 1100];
  }
  if (type === 'audio' || type === 'link' || type === 'image') {
    return [Math.max(delayMs + 400, 1100), Math.max(delayMs + 1500, 2200)];
  }
  return [Math.max(delayMs - 50, 650), Math.max(delayMs + 800, 1500)];
}

function decodeHtmlEntities(str) {
  if (!str || typeof str !== 'string') return '';
  const named = {
    '&amp;': '&',
    '&lt;': '<',
    '&gt;': '>',
    '&quot;': '"',
    '&#039;': "'",
    '&apos;': "'",
    '&nbsp;': ' ',
    '&middot;': '·'
  };
  return str
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : _;
    })
    .replace(/&#([0-9]+);/g, (_, dec) => {
      const code = parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : _;
    })
    .replace(/&(amp|lt|gt|quot|apos|nbsp|middot);/g, (m) => named[m] || m);
}

function extractMetaContent(html, propertyName) {
  if (!html || !propertyName) return '';
  const escaped = propertyName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const propFirst = new RegExp(
    `<meta[^>]+property=["']${escaped}["'][^>]+content=["']([^"']*)["']`,
    'i'
  );
  const contentFirst = new RegExp(
    `<meta[^>]+content=["']([^"']*)["'][^>]+property=["']${escaped}["']`,
    'i'
  );
  const match = propFirst.exec(html) || contentFirst.exec(html);
  return match && match[1] ? decodeHtmlEntities(match[1]).trim() : '';
}

async function fetchOpenGraphPreview(url, { fetchFn = globalThis.fetch, timeoutMs = 6000 } = {}) {
  if (!url || typeof fetchFn !== 'function') return null;

  const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
  const userAgents = ['facebookexternalhit/1.1', 'WhatsApp/2.23.20.0'];

  const fetchWithTimeout = async (targetUrl, options = {}) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetchFn(targetUrl, { ...options, signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
  };

  try {
    let title = '';
    let description = '';
    let imageUrl = '';
    let canonicalUrl = '';

    for (const ua of userAgents) {
      try {
        const res = await fetchWithTimeout(url, {
          headers: {
            'User-Agent': ua,
            'Accept-Language': 'en-US,en;q=0.9'
          },
          redirect: 'follow'
        });
        if (!res || !res.ok) continue;
        const html = await res.text();
        const foundTitle = extractMetaContent(html, 'og:title');
        const foundDesc = extractMetaContent(html, 'og:description');
        const foundImg = extractMetaContent(html, 'og:image');
        const foundUrl = extractMetaContent(html, 'og:url');
        if (foundTitle && !title) title = foundTitle;
        if (foundDesc && !description) description = foundDesc;
        if (foundImg && !imageUrl) imageUrl = foundImg;
        if (foundUrl && !canonicalUrl) canonicalUrl = foundUrl;
        if (title || imageUrl) break;
      } catch {}
    }

    // Normalize and cleanly trim title & description
    if (title) {
      const cleanedTitle = title.replace(/\u200b/g, '');
      const firstLine = cleanedTitle
        .split(/\r?\n/)
        .map((line) => line.replace(/\s+/g, ' ').trim())
        .find(Boolean) || '';
      title = firstLine.length > 160 ? firstLine.slice(0, 160).trim() : firstLine;
    }
    if (description) {
      const cleanedDesc = description.replace(/\u200b/g, '').replace(/\s+/g, ' ').trim();
      description = cleanedDesc.length > 220 ? cleanedDesc.slice(0, 220).trim() : cleanedDesc;
    }

    if (!title && !description && !imageUrl) return null;

    let imageBuffer = null;
    let imageMimeType = null;
    if (imageUrl) {
      try {
        const imgRes = await fetchWithTimeout(imageUrl, {
          headers: { 'User-Agent': 'facebookexternalhit/1.1' },
          redirect: 'follow'
        });
        if (imgRes && imgRes.ok) {
          const contentType = imgRes.headers?.get?.('content-type') || 'image/jpeg';
          const arrBuf = await imgRes.arrayBuffer();
          if (arrBuf && arrBuf.byteLength > 0 && arrBuf.byteLength <= MAX_IMAGE_BYTES) {
            imageBuffer = Buffer.from(arrBuf);
            imageMimeType = contentType.split(';')[0].trim() || 'image/jpeg';
          }
        }
      } catch {}
    }

    return {
      matchedText: url,
      canonicalUrl: canonicalUrl || url,
      title,
      description,
      imageBuffer,
      imageMimeType
    };
  } catch {
    return null;
  }
}

async function resolveLinkPreviewExtra(client, url, { fetchFn = globalThis.fetch } = {}) {
  if (!client?.pupPage || typeof client.pupPage.evaluate !== 'function' || !url) {
    return null;
  }

  try {
    // First probe WhatsApp Web's native link preview up to 2 attempts
    let nativeHasFullPreview = false;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const nativeRes = await client.pupPage.evaluate(async (targetUrl) => {
          try {
            const linkify = window.require ? window.require('WALinkify') : null;
            const previewAction = window.require ? window.require('WAWebLinkPreviewChatAction') : null;
            const link = linkify?.findLink ? linkify.findLink(targetUrl) : null;
            if (!link || !previewAction?.getLinkPreview) return null;
            const preview = await previewAction.getLinkPreview(link);
            const data = preview?.data;
            if (!data) return null;
            const rawTitle = typeof data.title === 'string' ? data.title.trim() : '';
            const isStubTitle = !rawTitle ||
              /^(https?:\/\/)?(www\.)?(facebook|fb)\.com\/?$/i.test(rawTitle) ||
              /^facebook$/i.test(rawTitle);
            const hasFullPreview = Boolean(
              !isStubTitle &&
              data.thumbnail &&
              (data.thumbnailDirectPath || data.hqThumbnail || data.thumbnailHQ)
            );
            return { hasFullPreview };
          } catch {
            return null;
          }
        }, url);
        if (nativeRes?.hasFullPreview) {
          nativeHasFullPreview = true;
          break;
        }
      } catch {}
      if (attempt === 0) {
        await sleep(800);
      }
    }

    if (nativeHasFullPreview) {
      return null;
    }

    const og = await fetchOpenGraphPreview(url, { fetchFn });
    if (!og) return null;

    let thumbResult = {};
    if (og.imageBuffer && og.imageBuffer.length > 0) {
      const rawBase64 = og.imageBuffer.toString('base64');
      const mimeType = og.imageMimeType || 'image/jpeg';
      try {
        const evaluated = await client.pupPage.evaluate(async (b64, mime) => {
          try {
            const img = new Image();
            await new Promise((resolve, reject) => {
              img.onload = resolve;
              img.onerror = reject;
              img.src = `data:${mime};base64,${b64}`;
            });

            // 1. Compact inline JPEG thumbnail (max width 240px, quality 0.75)
            const smallMaxW = 240;
            const smallScale = img.width > smallMaxW ? smallMaxW / img.width : 1;
            const smallW = Math.max(1, Math.round(img.width * smallScale));
            const smallH = Math.max(1, Math.round(img.height * smallScale));
            const smallCanvas = document.createElement('canvas');
            smallCanvas.width = smallW;
            smallCanvas.height = smallH;
            const smallCtx = smallCanvas.getContext('2d');
            let thumbnail = null;
            if (smallCtx) {
              smallCtx.drawImage(img, 0, 0, smallW, smallH);
              const smallDataUrl = smallCanvas.toDataURL('image/jpeg', 0.75);
              thumbnail = smallDataUrl.replace(/^data:image\/jpeg;base64,/, '');
            }

            // 2. HQ JPEG Blob (max width 780px, quality 0.85) + WhatsApp encrypted upload
            const out = { thumbnail };
            try {
              const hqMaxW = 780;
              const hqScale = img.width > hqMaxW ? hqMaxW / img.width : 1;
              const hqW = Math.max(1, Math.round(img.width * hqScale));
              const hqH = Math.max(1, Math.round(img.height * hqScale));
              const hqCanvas = document.createElement('canvas');
              hqCanvas.width = hqW;
              hqCanvas.height = hqH;
              const hqCtx = hqCanvas.getContext('2d');
              if (hqCtx) {
                hqCtx.drawImage(img, 0, 0, hqW, hqH);
                const hqBlob = await new Promise((resolve) =>
                  hqCanvas.toBlob((blob) => resolve(blob), 'image/jpeg', 0.85)
                );
                const uploadMgr = window.require ? window.require('WAWebUploadManager') : null;
                const qplMod = window.require ? window.require('WAWebStartMediaUploadQpl') : null;
                if (hqBlob && uploadMgr?.encryptAndUpload && window.WWebJS?.getFileHash && window.WWebJS?.generateHash) {
                  const filehash = await window.WWebJS.getFileHash(hqBlob);
                  const mediaKey = await window.WWebJS.generateHash(32);
                  const controller = new AbortController();
                  const uploadQpl = qplMod?.startMediaUploadQpl
                    ? qplMod.startMediaUploadQpl({ entryPoint: 'MediaUpload' })
                    : undefined;
                  const uploaded = await uploadMgr.encryptAndUpload({
                    blob: hqBlob,
                    type: 'thumbnail-link',
                    signal: controller.signal,
                    mediaKey,
                    uploadQpl
                  });
                  if (uploaded?.directPath) {
                    out.thumbnailDirectPath = uploaded.directPath;
                    out.thumbnailSha256 = filehash;
                    out.thumbnailEncSha256 = uploaded.encFilehash;
                    out.thumbnailMediaKey = mediaKey;
                    out.thumbnailWidth = hqW;
                    out.thumbnailHeight = hqH;
                  }
                }
              }
            } catch {}

            return out;
          } catch {
            return null;
          }
        }, rawBase64, mimeType);

        if (typeof evaluated === 'string' && evaluated) {
          thumbResult = { thumbnail: evaluated };
        } else if (evaluated && typeof evaluated === 'object') {
          thumbResult = evaluated;
        }

        if (!thumbResult.thumbnail && og.imageBuffer.length <= 100 * 1024) {
          thumbResult.thumbnail = rawBase64;
        }
      } catch {
        if (og.imageBuffer.length <= 100 * 1024) {
          thumbResult.thumbnail = rawBase64;
        }
      }
    }

    return {
      matchedText: og.matchedText || url,
      canonicalUrl: og.canonicalUrl || url,
      title: og.title || '',
      description: og.description || '',
      ...(thumbResult.thumbnail ? { thumbnail: thumbResult.thumbnail } : {}),
      ...(thumbResult.thumbnailDirectPath ? {
        thumbnailDirectPath: thumbResult.thumbnailDirectPath,
        thumbnailSha256: thumbResult.thumbnailSha256,
        thumbnailEncSha256: thumbResult.thumbnailEncSha256,
        thumbnailMediaKey: thumbResult.thumbnailMediaKey,
        thumbnailWidth: thumbResult.thumbnailWidth,
        thumbnailHeight: thumbResult.thumbnailHeight,
        richPreviewType: 0
      } : {}),
      preview: true,
      subtype: 'url'
    };
  } catch {
    return null;
  }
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
  delayMs = 700,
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
          const sendOptions = {
            linkPreview: true,
            waitUntilMsgSent: true
          };
          const extraPreview = await resolveLinkPreviewExtra(client, item.url || contentToSend);
          if (extraPreview) {
            sendOptions.extra = extraPreview;
          }
          const res = await sendWithTimeout(client.sendMessage(targetChat, contentToSend, sendOptions));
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
  computeWelcomeDelayRange,
  decodeHtmlEntities,
  fetchOpenGraphPreview,
  resolveLinkPreviewExtra
};
