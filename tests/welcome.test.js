const { describe, it } = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { initDb } = require('../src/db');
const { handleMessageCreate } = require('../src/bot');
const { DEFAULT_WELCOME_MESSAGES, getWelcomeMessages, sendWelcomeDemo } = require('../src/welcome');

describe('Welcome Demo Module', () => {
  it('DEFAULT_WELCOME_MESSAGES and welcome_messages.json define exact 8-part sequence with jinnat.mp3 then voice1.mp3', () => {
    for (const seq of [DEFAULT_WELCOME_MESSAGES, getWelcomeMessages()]) {
      assert.strictEqual(seq.length, 8);
      assert.strictEqual(seq[0].type, 'text');
      assert.strictEqual(seq[1].type, 'audio');
      assert.strictEqual(seq[1].filename, 'jinnat.mp3');
      assert.strictEqual(seq[2].type, 'audio');
      assert.strictEqual(seq[2].filename, 'voice1.mp3');
      assert.strictEqual(seq[3].type, 'link');
      assert.strictEqual(seq[3].url, 'https://www.youtube.com/watch?v=7w0kthHSFUM');
      assert.strictEqual(seq[4].type, 'text');
      assert.strictEqual(seq[5].type, 'text');
      assert.strictEqual(seq[6].type, 'text');
      assert.strictEqual(seq[7].type, 'text');
      assert.strictEqual(seq[7].text, 'উপরের স্যাম্পলগুলো শুনে দেখুন, তারপর বিস্তারিত কথা হবে ইন শা আল্লাহ');
    }
  });

  it('sendWelcomeDemo sends messages in exact order with voice options and link preview', async () => {
    const db = initDb(':memory:');
    const sent = [];

    const mockClient = {
      sendMessage: async (chat, content, options) => {
        sent.push({ chat, content, options });
        return { id: { _serialized: `msg_${sent.length}` } };
      }
    };

    // Pre-insert a pending lead
    db.prepare('INSERT INTO leads (phone_number, name) VALUES (?, ?)').run('8801700000001', 'Lead One');

    const res = await sendWelcomeDemo({
      client: mockClient,
      targetChat: '8801700000001@c.us',
      db,
      phone: '8801700000001',
      delayMs: 0
    });

    assert.strictEqual(res.success, true);
    assert.strictEqual(sent.length, 8);

    // 1. Text 1 with waitUntilMsgSent: true
    assert.strictEqual(sent[0].chat, '8801700000001@c.us');
    assert.strictEqual(sent[0].content, 'ডেমোগুলো শুনে দেখুন');
    assert.strictEqual(sent[0].options?.waitUntilMsgSent, true);

    // 2. Voice Demo 1 (jinnat.mp3) as playable audio (not ptt, not document) with waitUntilMsgSent: true
    assert.strictEqual(sent[1].options?.sendAudioAsVoice, false);
    assert.strictEqual(sent[1].options?.sendMediaAsDocument, false);
    assert.strictEqual(sent[1].options?.waitUntilMsgSent, true);
    assert.ok(sent[1].content?.filename?.includes('jinnat') || sent[1].content?.mimetype?.includes('audio'));

    // 3. Voice Demo 2 (voice1.mp3) as playable audio (not ptt, not document) with waitUntilMsgSent: true
    assert.strictEqual(sent[2].options?.sendAudioAsVoice, false);
    assert.strictEqual(sent[2].options?.sendMediaAsDocument, false);
    assert.strictEqual(sent[2].options?.waitUntilMsgSent, true);
    assert.ok(sent[2].content?.filename?.includes('voice1') || sent[2].content?.mimetype?.includes('audio'));

    // 4. Link with YouTube URL and linkPreview: true right after voices with waitUntilMsgSent: true
    assert.strictEqual(sent[3].content, 'https://www.youtube.com/watch?v=7w0kthHSFUM');
    assert.strictEqual(sent[3].options?.linkPreview, true);
    assert.strictEqual(sent[3].options?.waitUntilMsgSent, true);

    // 5-7. Informational text sequence with waitUntilMsgSent: true
    assert.ok(sent[4].content.includes('বাংলাদেশ'));
    assert.strictEqual(sent[4].options?.waitUntilMsgSent, true);
    assert.ok(sent[5].content.includes('স্ক্রিপ্ট'));
    assert.strictEqual(sent[5].options?.waitUntilMsgSent, true);
    assert.ok(sent[6].content.includes('অগ্রিম'));
    assert.strictEqual(sent[6].options?.waitUntilMsgSent, true);

    // 8. Final closing text with waitUntilMsgSent: true
    assert.strictEqual(sent[7].content, 'উপরের স্যাম্পলগুলো শুনে দেখুন, তারপর বিস্তারিত কথা হবে ইন শা আল্লাহ');
    assert.strictEqual(sent[7].options?.waitUntilMsgSent, true);

    // Verify welcome_sent updated to 1 in DB
    const lead = db.prepare('SELECT welcome_sent FROM leads WHERE phone_number = ?').get('8801700000001');
    assert.strictEqual(lead.welcome_sent, 1);

    // Calling again skips sending because welcome_sent is 1
    const res2 = await sendWelcomeDemo({
      client: mockClient,
      targetChat: '8801700000001@c.us',
      db,
      phone: '8801700000001',
      delayMs: 0
    });
    assert.strictEqual(res2.success, false);
    assert.strictEqual(res2.reason, 'ALREADY_SENT');
    assert.strictEqual(sent.length, 8); // No extra messages sent
  });

  it('sendWelcomeDemo sends audio with sendAudioAsVoice: false and sendMediaAsDocument: false', async () => {
    const db = initDb(':memory:');
    const sent = [];

    const mockClient = {
      sendMessage: async (chat, content, options) => {
        sent.push({ chat, content, options });
        return { id: { _serialized: `msg_${sent.length}` } };
      }
    };

    const res = await sendWelcomeDemo({
      client: mockClient,
      targetChat: '8801700000002@c.us',
      messages: [
        { type: 'audio', filename: 'voice1.wav', filePath: path.join(__dirname, '..', 'voice1.wav') }
      ],
      delayMs: 0
    });

    assert.strictEqual(res.success, true);
    assert.strictEqual(sent.length, 1);
    assert.strictEqual(sent[0].options?.sendAudioAsVoice, false);
    assert.strictEqual(sent[0].options?.sendMediaAsDocument, false);
  });

  it('handleMessageCreate automatically sends welcome demo on first message from a new contact', async () => {
    const db = initDb(':memory:');
    const sent = [];

    const client = {
      info: { wid: { _serialized: '8801999999999@c.us' } },
      getContactById: async () => ({ name: 'New Inbound Lead', pushname: 'Inbound' }),
      sendMessage: async (chat, content, options) => {
        sent.push({ chat, content, options });
        return { id: { _serialized: `msg_${sent.length}` } };
      }
    };

    const firstMsg = {
      fromMe: false,
      from: '8801788888888@c.us',
      to: '8801999999999@c.us',
      body: 'হ্যালো ভাইয়া, ভয়েস দেওয়ার রেট কত?',
      id: { remote: '8801788888888@c.us' }
    };

    const res1 = await handleMessageCreate({ msg: firstMsg, client, db });
    assert.strictEqual(res1.action, 'RECORDED_NEW_LEAD');
    assert.strictEqual(res1.details.welcomeResult?.success, true);

    // Full sequence was sent to the lead
    assert.strictEqual(sent.length, 8);
    assert.strictEqual(sent[0].chat, '8801788888888@c.us');
    assert.strictEqual(sent[0].content, 'ডেমোগুলো শুনে দেখুন');

    // Second message from the same lead: must NOT send welcome demo again
    const secondMsg = {
      fromMe: false,
      from: '8801788888888@c.us',
      to: '8801999999999@c.us',
      body: 'ডেমো দেখলাম, অনেক ভালো লাগলো!',
      id: { remote: '8801788888888@c.us' }
    };

    const res2 = await handleMessageCreate({ msg: secondMsg, client, db });
    assert.strictEqual(res2.action, 'IGNORED_NOT_FROM_ME');
    assert.strictEqual(sent.length, 8); // Count unchanged
  });

  it('outgoing demo audio messages (e.g. voice1.wav / voice2.mp3) are NEVER billed to customers', async () => {
    const db = initDb(':memory:');
    const sent = [];
    const client = {
      info: { wid: { _serialized: '8801999999999@c.us' } },
      sendMessage: async (chat, content, options) => {
        sent.push({ chat, content, options });
        return { id: { _serialized: `msg_${sent.length}` } };
      }
    };

    // Case 1: Audio with voice1.wav filename
    const demoMsg1 = {
      fromMe: true,
      from: '8801999999999@c.us',
      to: '8801799999999@c.us',
      id: { remote: '8801799999999@c.us', id: 'demo_msg_01', _serialized: 'true_8801799999999@c.us_demo_msg_01' },
      type: 'audio',
      filename: 'voice1.wav',
      hasMedia: true,
      duration: 92
    };

    const res1 = await handleMessageCreate({ msg: demoMsg1, client, db });
    assert.strictEqual(res1.action, 'IGNORED_DEMO_AUDIO');
    assert.strictEqual(sent.length, 0, 'No bill message should be sent for demo audio 1');

    // Case 2: Audio with jinnat.mp3 filename
    const demoMsg2 = {
      fromMe: true,
      from: '8801999999999@c.us',
      to: '8801799999999@c.us',
      id: { remote: '8801799999999@c.us', id: 'demo_msg_02', _serialized: 'true_8801799999999@c.us_demo_msg_02' },
      type: 'audio',
      filename: 'jinnat.mp3',
      hasMedia: true,
      duration: 99
    };

    const res2 = await handleMessageCreate({ msg: demoMsg2, client, db });
    assert.strictEqual(res2.action, 'IGNORED_DEMO_AUDIO');
    assert.strictEqual(sent.length, 0, 'No bill message should be sent for jinnat.mp3 demo audio');

    // Case 3: Playable audio sent to a fresh lead without order
    db.prepare("INSERT INTO leads (phone_number, name, welcome_sent, first_contact_at) VALUES (?, ?, 1, CURRENT_TIMESTAMP)").run('8801799999999', 'Fresh Lead');
    const demoMsg3 = {
      fromMe: true,
      from: '8801999999999@c.us',
      to: '8801799999999@c.us',
      id: { remote: '8801799999999@c.us', id: 'demo_msg_03', _serialized: 'true_8801799999999@c.us_demo_msg_03' },
      type: 'audio',
      hasMedia: true,
      duration: 85
    };

    const res3 = await handleMessageCreate({ msg: demoMsg3, client, db });
    assert.strictEqual(res3.action, 'IGNORED_DEMO_AUDIO');
    assert.strictEqual(sent.length, 0, 'No bill message should be sent to lead without order');

    // Verify 0 transactions were recorded in DB
    const txs = db.prepare('SELECT * FROM transactions WHERE phone_number = ?').all('8801799999999');
    assert.strictEqual(txs.length, 0, 'No transactions should be recorded for demo audios');

    db.close();
  });

  it('triggers welcome sequence when Preenan sends "demo" or "!demo"', async () => {
    const db = initDb(':memory:');
    const sent = [];
    const client = {
      info: { wid: { _serialized: '8801999999999@c.us' } },
      sendMessage: async (chat, content, options) => {
        sent.push({ chat, content, options });
        return { id: { _serialized: `msg_${sent.length}` } };
      },
      getContactById: async () => ({ isMyContact: true, name: 'Preenan' })
    };

    // Preenan sends 'demo'
    const preenanMsg = {
      fromMe: false,
      from: '8801605154774@c.us',
      to: '8801999999999@c.us',
      id: { remote: '8801605154774@c.us', id: 'preenan_msg_1' },
      body: 'demo'
    };

    const res = await handleMessageCreate({ msg: preenanMsg, client, db });
    assert.strictEqual(res.action, 'TEST_WELCOME_DEMO_SENT');
    assert.strictEqual(res.details.recipient, '8801605154774');
    assert.strictEqual(sent.length, 8);
    assert.strictEqual(sent[0].content, 'ডেমোগুলো শুনে দেখুন');

    // Preenan sends '!demo' second time - force bypasses welcome_sent
    const preenanMsg2 = {
      fromMe: false,
      from: '8801605154774@c.us',
      to: '8801999999999@c.us',
      id: { remote: '8801605154774@c.us', id: 'preenan_msg_2' },
      body: '!demo'
    };

    const res2 = await handleMessageCreate({ msg: preenanMsg2, client, db });
    assert.strictEqual(res2.action, 'TEST_WELCOME_DEMO_SENT');
    assert.strictEqual(sent.length, 16); // sent another 8 messages

    // Preenan sends regular non-demo message
    const preenanMsg3 = {
      fromMe: false,
      from: '8801605154774@c.us',
      to: '8801999999999@c.us',
      id: { remote: '8801605154774@c.us', id: 'preenan_msg_3' },
      body: 'কেমন আছেন?'
    };

    const res3 = await handleMessageCreate({ msg: preenanMsg3, client, db });
    assert.notStrictEqual(res3.action, 'TEST_WELCOME_DEMO_SENT');
    assert.strictEqual(sent.length, 16);

    // Non-Preenan contact sends 'demo'
    const otherMsg = {
      fromMe: false,
      from: '8801700000099@c.us',
      to: '8801999999999@c.us',
      id: { remote: '8801700000099@c.us', id: 'other_msg_1' },
      body: 'demo'
    };

    const res4 = await handleMessageCreate({ msg: otherMsg, client, db });
    assert.notStrictEqual(res4.action, 'TEST_WELCOME_DEMO_SENT');

    // Self-chat sends 'demo'
    const selfMsg = {
      fromMe: false,
      from: '8801999999999@c.us',
      to: '8801999999999@c.us',
      id: { remote: '8801999999999@c.us', id: 'self_demo_1' },
      body: 'demo'
    };

    const res5 = await handleMessageCreate({ msg: selfMsg, client, db });
    assert.strictEqual(res5.action, 'TEST_WELCOME_DEMO_SENT');

    db.close();
  });

  it('triggers welcome sequence when anyone sends "demosample" (testing purpose)', async () => {
    const db = initDb(':memory:');
    const sent = [];
    const client = {
      info: { wid: { _serialized: '8801999999999@c.us' } },
      sendMessage: async (chat, content, options) => {
        sent.push({ chat, content, options });
        return { id: { _serialized: `msg_${sent.length}` } };
      },
      getContactById: async () => ({ isMyContact: true, name: 'Saved Tester' })
    };

    // 1. Non-Preenan saved contact sends 'demosample'
    const testerMsg1 = {
      fromMe: false,
      from: '8801700000088@c.us',
      to: '8801999999999@c.us',
      id: { remote: '8801700000088@c.us', id: 'tester_msg_1' },
      body: 'demosample'
    };

    const res1 = await handleMessageCreate({ msg: testerMsg1, client, db });
    assert.strictEqual(res1.action, 'TEST_WELCOME_DEMO_SENT');
    assert.strictEqual(res1.details.recipient, '8801700000088');
    assert.strictEqual(sent.length, 8);
    assert.strictEqual(sent[0].content, 'ডেমোগুলো শুনে দেখুন');

    // 2. Sending 'DemoSample' a second time still sends all 8 messages (force bypasses welcome_sent)
    const testerMsg2 = {
      fromMe: false,
      from: '8801700000088@c.us',
      to: '8801999999999@c.us',
      id: { remote: '8801700000088@c.us', id: 'tester_msg_2' },
      body: 'DemoSample'
    };

    const res2 = await handleMessageCreate({ msg: testerMsg2, client, db });
    assert.strictEqual(res2.action, 'TEST_WELCOME_DEMO_SENT');
    assert.strictEqual(sent.length, 16);

    // 3. Self-chat sends 'demosample'
    const selfMsg = {
      fromMe: false,
      from: '8801999999999@c.us',
      to: '8801999999999@c.us',
      id: { remote: '8801999999999@c.us', id: 'self_demosample_1' },
      body: 'demosample'
    };

    const res3 = await handleMessageCreate({ msg: selfMsg, client, db });
    assert.strictEqual(res3.action, 'TEST_WELCOME_DEMO_SENT');
    assert.strictEqual(sent.length, 24);

    // 4. Group chat sends 'demosample' -> ignored
    const groupMsg = {
      fromMe: false,
      from: '120363000000000001@g.us',
      to: '8801999999999@c.us',
      id: { remote: '120363000000000001@g.us', id: 'group_demosample_1' },
      body: 'demosample'
    };

    const res4 = await handleMessageCreate({ msg: groupMsg, client, db });
    assert.strictEqual(res4.action, 'IGNORED_GROUP');
    assert.strictEqual(sent.length, 24);

    db.close();
  });

  it('sendWelcomeDemo blocks concurrent executions for the same chat to prevent interleaving', async () => {
    let delayResolve;
    const slowClient = {
      sendMessage: async () => {
        await new Promise(r => { delayResolve = r; });
        return { id: { _serialized: 'msg_slow' } };
      }
    };

    // First call begins and pauses on slow send
    const p1 = sendWelcomeDemo({
      client: slowClient,
      targetChat: '8801755555555@c.us',
      messages: [{ type: 'text', text: 'Hello' }],
      delayMs: 0
    });

    // Immediate second call for the same target chat must be rejected as ALREADY_IN_PROGRESS
    const res2 = await sendWelcomeDemo({
      client: slowClient,
      targetChat: '8801755555555@c.us',
      messages: [{ type: 'text', text: 'Hello again' }],
      delayMs: 0
    });
    assert.strictEqual(res2.success, false);
    assert.strictEqual(res2.reason, 'ALREADY_IN_PROGRESS');

    // Unblock the first call
    if (delayResolve) delayResolve();
    const res1 = await p1;
    assert.strictEqual(res1.success, true);
  });

  it('sendWelcomeDemo applies compact initial first-reply random delay (800-1800ms) and randomized inter-message jitter', async () => {
    const mockClient = {
      sendMessage: async () => ({ id: { _serialized: 'msg_rnd' } })
    };

    const recordedDelaysLow = [];
    await sendWelcomeDemo({
      client: mockClient,
      targetChat: '8801766666661@c.us',
      messages: [
        { type: 'text', text: 'First msg' },
        { type: 'audio', filename: 'jinnat.mp3' },
        { type: 'text', text: 'Last msg' }
      ],
      delayMs: 1500,
      randomFn: () => 0,
      sleepFn: async (ms) => { recordedDelaysLow.push(ms); }
    });

    assert.deepStrictEqual(recordedDelaysLow, [800, 1500, 2500]);

    const recordedDelaysHigh = [];
    await sendWelcomeDemo({
      client: mockClient,
      targetChat: '8801766666662@c.us',
      messages: [
        { type: 'text', text: 'First msg' },
        { type: 'audio', filename: 'jinnat.mp3' },
        { type: 'text', text: 'Last msg' }
      ],
      delayMs: 1500,
      randomFn: () => 0.9999,
      sleepFn: async (ms) => { recordedDelaysHigh.push(ms); }
    });

    assert.deepStrictEqual(recordedDelaysHigh, [1800, 3200, 4500]);
  });
});
