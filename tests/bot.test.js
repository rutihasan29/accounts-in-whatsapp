const { describe, it } = require('node:test');
const assert = require('node:assert');
const { initDb, getDueList, createVoiceJobOrder, getVoiceJobOrder, setBotSetting } = require('../src/db');
const {
  formatDueReport,
  handleMessageCreate,
  handleMessageRevoke,
  getCandidateMessageIds
} = require('../src/bot');

describe('Bot Message Router', () => {
  it('formatDueReport formats list nicely in Bengali', () => {
    const list = [
      { phone_number: '8801712345678', name: 'করিম', due_amount: 400 },
      { phone_number: '8801812345678', name: null, due_amount: 150 }
    ];
    const report = formatDueReport(list);
    assert.ok(report.includes('📋 *বকেয়া তালিকা (Due List)*'));
    assert.ok(report.includes('8801712345678 (করিম): ৪০০ টাকা'));
    assert.ok(report.includes('8801812345678: ১৫০ টাকা'));
    assert.ok(report.includes('মোট বকেয়া: ৫৫০ টাকা (২ জন গ্রাহক)'));
  });

  it('formatDueReport rounds floating-point totalDue to avoid float inaccuracies', () => {
    // 10.1 + 20.2 === 30.299999999999997 in IEEE 754
    const list = [
      { phone_number: '8801711111111', name: null, due_amount: 10.1 },
      { phone_number: '8801722222222', name: null, due_amount: 20.2 }
    ];
    const report = formatDueReport(list);
    assert.ok(report.includes('মোট বকেয়া: ৩০.৩ টাকা (২ জন গ্রাহক)'));
    assert.strictEqual(report.includes('৩০.২৯৯৯৯৯'), false);
  });

  it('formatDueReport handles empty list', () => {
    const report = formatDueReport([]);
    assert.strictEqual(report, '✅ বর্তমানে কোনো গ্রাহকের বকেয়া নেই!');
  });

  it('ignores incoming messages from customer (fromMe === false)', async () => {
    const db = initDb(':memory:');
    const msg = { fromMe: false, body: 'বিল ৩০ টাকা', to: '8801700000000@c.us' };
    const res = await handleMessageCreate({ msg, client: {}, db });
    assert.strictEqual(res.action, 'IGNORED_NOT_FROM_ME');
  });

  it('ignores group messages', async () => {
    const db = initDb(':memory:');
    const msg = { fromMe: true, body: 'বিল ৩০ টাকা', to: '123456789-group@g.us' };
    const res = await handleMessageCreate({ msg, client: {}, db });
    assert.strictEqual(res.action, 'IGNORED_GROUP');
  });

  it('processes Bengali script in "generated voice" group using Cartesia and delivers .wav document', async () => {
    const db = initDb(':memory:');
    const groupJid = '120363111222333@g.us';
    const chat = { id: { _serialized: groupJid }, name: 'generated voice', isGroup: true };
    let sentMedia = null;
    let sentOptions = null;
    let sentTarget = null;

    const mockClient = {
      sendMessage: async (target, media, options) => {
        sentTarget = target;
        sentMedia = media;
        sentOptions = options;
        return { id: { _serialized: 'msg-doc-999' } };
      }
    };

    const msg = {
      id: { _serialized: 'incoming-script-1', remote: groupJid },
      type: 'chat',
      body: 'মৌলভীবাজারের জুড়ী নদীতে আকস্মিক পানি বৃদ্ধি পেয়েছে।',
      to: groupJid,
      from: '8801700000002@c.us',
      getChat: async () => chat
    };

    const res = await handleMessageCreate({ msg, client: mockClient, db });
    assert.strictEqual(res.action, 'GENERATED_VOICE_SENT');
    assert.strictEqual(sentTarget, groupJid);
    assert.strictEqual(sentOptions.sendMediaAsDocument, true);
    assert.strictEqual(sentMedia.mimetype, 'audio/mpeg');
    assert.ok(sentMedia.filename.includes('মৌলভীবাজারের'));
    assert.ok(sentMedia.filename.endsWith('.mp3'));

    // Verify no customer billing or transactions were created
    const transactions = db.prepare('SELECT * FROM transactions').all();
    assert.strictEqual(transactions.length, 0);
  });

  it('strictly ignores bot-generated messages and delivery captions in "generated voice" group', async () => {
    const db = initDb(':memory:');
    const groupJid = '120363111222333@g.us';
    const chat = { id: { _serialized: groupJid }, name: 'generated voice', isGroup: true };
    const { formatCartesiaDeliveryReport } = require('../src/tts');

    // Case 1: Delivery report caption message
    const captionMsg = {
      id: { _serialized: 'bot-delivery-report-msg', remote: groupJid },
      type: 'chat',
      body: formatCartesiaDeliveryReport({ voice: 'malia', durationSeconds: 30, remainingCredits: 500000 }),
      fromMe: true,
      to: groupJid,
      from: '8801999999999@c.us',
      getChat: async () => chat
    };
    const res1 = await handleMessageCreate({ msg: captionMsg, client: {}, db });
    assert.strictEqual(res1.action, 'IGNORED_BOT_SYSTEM_MESSAGE');

    // Case 2: Voice switch confirmation message
    const switchMsg = {
      id: { _serialized: 'bot-switch-report-msg', remote: groupJid },
      type: 'chat',
      body: '✅ গ্রুপের ডিফল্ট ভয়েস পরিবর্তন করা হয়েছে: *মালিয়া (Malia)*\nএখন থেকে সরাসরি যেকোনো স্ক্রিপ্ট পাঠালে মালিয়ার কণ্ঠে ভয়েস তৈরি হবে।',
      fromMe: true,
      to: groupJid,
      from: '8801999999999@c.us',
      getChat: async () => chat
    };
    const res2 = await handleMessageCreate({ msg: switchMsg, client: {}, db });
    assert.strictEqual(res2.action, 'IGNORED_BOT_SYSTEM_MESSAGE');

    // Case 3: Interactive help guide
    const helpMsg = {
      id: { _serialized: 'bot-help-report-msg', remote: groupJid },
      type: 'chat',
      body: '🎙️ *কার্তেসিয়া এআই ভয়েস কমান্ড গাইড:*\n• ডিফল্ট পরিবর্তন করতে:\n• সরাসরি যেকোনো সাধারণ স্ক্রিপ্ট পাঠালে',
      fromMe: true,
      to: groupJid,
      from: '8801999999999@c.us',
      getChat: async () => chat
    };
    const res3 = await handleMessageCreate({ msg: helpMsg, client: {}, db });
    assert.strictEqual(res3.action, 'IGNORED_BOT_SYSTEM_MESSAGE');
  });

  it('strictly ignores recent bot-sent text messages in "generated voice" group via echo suppression', async () => {
    const db = initDb(':memory:');
    const groupJid = '120363111222333@g.us';
    const chat = { id: { _serialized: groupJid }, name: 'generated voice', isGroup: true };
    const { recentSentBotTexts } = require('../src/tts');

    const echoText = 'একটি বিশেষ ঘোষণা: কার্তেসিয়া ভয়েস সার্ভিস প্রস্তুত।';
    recentSentBotTexts.add(echoText);

    const echoMsg = {
      id: { _serialized: 'bot-outgoing-echo-msg', remote: groupJid },
      type: 'chat',
      body: echoText,
      fromMe: true,
      to: groupJid,
      from: '8801999999999@c.us',
      getChat: async () => chat
    };

    const res = await handleMessageCreate({ msg: echoMsg, client: {}, db });
    assert.strictEqual(res.action, 'IGNORED_SELF_BOT_ECHO');
    recentSentBotTexts.delete(echoText);
  });

  it('strictly ignores inbound group messages and never calls classifier or escalates', async () => {
    const db = initDb(':memory:');
    let classifierCalled = false;
    const classifierFn = async () => {
      classifierCalled = true;
      return { classification: 'OTHER', confidence: 'HIGH' };
    };

    // Case 1: WhatsApp Multi-device group message with author and 120363 JID
    const groupMsg1 = {
      fromMe: false,
      from: '120363229586789471@g.us',
      author: '8801700000001@c.us',
      id: { remote: '120363229586789471@g.us:1', participant: '8801700000001@c.us' },
      body: 'https://somewebsite.com/news-story',
      isGroup: true
    };
    const res1 = await handleMessageCreate({
      msg: groupMsg1,
      client: { info: { wid: { _serialized: '8801999999999@c.us' } } },
      db,
      classifierFn
    });
    assert.strictEqual(res1.action, 'IGNORED_GROUP');
    assert.strictEqual(classifierCalled, false, 'AI classifier must NOT be invoked for group messages');

    // Case 2: Inbound group message without isGroup flag but with @g.us in id.remote
    const groupMsg2 = {
      fromMe: false,
      from: '8801700000002@c.us',
      id: { remote: '120363000000000000@g.us' },
      body: 'Important group alert'
    };
    const res2 = await handleMessageCreate({
      msg: groupMsg2,
      client: { info: { wid: { _serialized: '8801999999999@c.us' } } },
      db,
      classifierFn
    });
    assert.strictEqual(res2.action, 'IGNORED_GROUP');
    assert.strictEqual(classifierCalled, false);

    // Case 3: Broadcast or newsletter message
    const broadcastMsg = {
      fromMe: false,
      from: 'status@broadcast',
      body: 'Status update'
    };
    const res3 = await handleMessageCreate({
      msg: broadcastMsg,
      client: { info: { wid: { _serialized: '8801999999999@c.us' } } },
      db,
      classifierFn
    });
    assert.strictEqual(res3.action, 'IGNORED_GROUP');
    assert.strictEqual(classifierCalled, false);
  });

  it('silently records bill in customer chat without replying', async () => {
    const db = initDb(':memory:');
    let replyCalled = false;
    const msg = {
      fromMe: true,
      body: 'বিল ৪০০ টাকা',
      to: '8801712345678@c.us',
      reply: () => { replyCalled = true; }
    };
    const client = {
      info: { wid: { _serialized: '8801999999999@c.us' } },
      getContactById: async () => ({ name: 'Test Customer', pushname: 'Customer' })
    };

    const res = await handleMessageCreate({ msg, client, db });
    assert.strictEqual(res.action, 'RECORDED_BILL');
    assert.strictEqual(res.details.amount, 400);
    assert.strictEqual(res.details.phone, '8801712345678');
    assert.strictEqual(replyCalled, false, 'Should be completely silent in customer chat');
  });

  it('silently records payment in customer chat without replying', async () => {
    const db = initDb(':memory:');
    let replyCalled = false;
    const msg = {
      fromMe: true,
      body: '৫৬ টাকা পেয়েছি, ধন্যবাদ',
      to: '8801712345678@c.us',
      reply: () => { replyCalled = true; }
    };
    const client = {
      info: { wid: { _serialized: '8801999999999@c.us' } },
      getContactById: async () => ({ name: 'Test Customer' })
    };

    const res = await handleMessageCreate({ msg, client, db });
    assert.strictEqual(res.action, 'RECORDED_PAYMENT');
    assert.strictEqual(res.details.amount, 56);
    assert.strictEqual(replyCalled, false);
  });

  it('sets total due for a new customer when বকেয়া ২৩০০ টাকা is sent (adds bill of 2300)', async () => {
    const db = initDb(':memory:');
    const msg = {
      fromMe: true,
      body: 'বকেয়া ২৩০০ টাকা',
      to: '8801712345678@c.us'
    };
    const client = {
      info: { wid: { _serialized: '8801999999999@c.us' } },
      getContactById: async () => ({ name: 'Test Customer' })
    };

    const res = await handleMessageCreate({ msg, client, db });
    assert.strictEqual(res.action, 'SET_DUE_ADJUSTED');
    assert.strictEqual(res.details.targetDue, 2300);
    assert.strictEqual(res.details.adjustmentType, 'BILL');
    assert.strictEqual(res.details.adjustmentAmount, 2300);
    assert.strictEqual(res.details.dueAmount, 2300);

    const dueList = getDueList(db);
    assert.strictEqual(dueList.length, 1);
    assert.strictEqual(dueList[0].due_amount, 2300);
  });

  it('adjusts total due upward when customer already has due (e.g. 500 Tk due + বকেয়া ২৩০০ টাকা -> adds bill 1800 Tk)', async () => {
    const db = initDb(':memory:');
    const client = {
      info: { wid: { _serialized: '8801999999999@c.us' } },
      getContactById: async () => ({ name: 'Test Customer' })
    };

    // Customer has initial bill of 500
    await handleMessageCreate({
      msg: { fromMe: true, body: 'বিল ৫০০ টাকা', to: '8801712345678@c.us' },
      client,
      db
    });

    // Now set total due to 2300
    const res = await handleMessageCreate({
      msg: { fromMe: true, body: 'বকেয়া ২৩০০ টাকা', to: '8801712345678@c.us' },
      client,
      db
    });

    assert.strictEqual(res.action, 'SET_DUE_ADJUSTED');
    assert.strictEqual(res.details.previousDue, 500);
    assert.strictEqual(res.details.adjustmentType, 'BILL');
    assert.strictEqual(res.details.adjustmentAmount, 1800);
    assert.strictEqual(res.details.dueAmount, 2300);

    const dueList = getDueList(db);
    assert.strictEqual(dueList[0].due_amount, 2300);
  });

  it('adjusts total due downward when customer has higher due (e.g. 3000 Tk due + বকেয়া ২৩০০ টাকা -> adds payment 700 Tk)', async () => {
    const db = initDb(':memory:');
    const client = {
      info: { wid: { _serialized: '8801999999999@c.us' } },
      getContactById: async () => ({ name: 'Test Customer' })
    };

    // Customer has initial bill of 3000
    await handleMessageCreate({
      msg: { fromMe: true, body: 'বিল ৩০০০ টাকা', to: '8801712345678@c.us' },
      client,
      db
    });

    // Now set total due to 2300
    const res = await handleMessageCreate({
      msg: { fromMe: true, body: 'বকেয়া ২৩০০ টাকা', to: '8801712345678@c.us' },
      client,
      db
    });

    assert.strictEqual(res.action, 'SET_DUE_ADJUSTED');
    assert.strictEqual(res.details.previousDue, 3000);
    assert.strictEqual(res.details.adjustmentType, 'PAYMENT');
    assert.strictEqual(res.details.adjustmentAmount, 700);
    assert.strictEqual(res.details.dueAmount, 2300);

    const dueList = getDueList(db);
    assert.strictEqual(dueList[0].due_amount, 2300);
  });

  it('does not create new transaction if customer already has exactly the target due', async () => {
    const db = initDb(':memory:');
    const client = {
      info: { wid: { _serialized: '8801999999999@c.us' } },
      getContactById: async () => ({ name: 'Test Customer' })
    };

    // Customer has initial bill of 2300
    await handleMessageCreate({
      msg: { fromMe: true, body: 'বিল ২৩০০ টাকা', to: '8801712345678@c.us' },
      client,
      db
    });

    // Send 'বকেয়া ২৩০০ টাকা' when balance is already 2300
    const res = await handleMessageCreate({
      msg: { fromMe: true, body: 'বকেয়া ২৩০০ টাকা', to: '8801712345678@c.us' },
      client,
      db
    });

    assert.strictEqual(res.action, 'SET_DUE_UNCHANGED');
    assert.strictEqual(res.details.dueAmount, 2300);
  });

  it('replies with due list when !due command sent to self-chat', async () => {
    const db = initDb(':memory:');
    const ownerWid = '8801999999999@c.us';
    let replyMessage = '';

    // First record a bill for a customer
    const msgBill = {
      fromMe: true,
      body: 'বিল ৫০০ টাকা',
      to: '8801712345678@c.us',
      reply: () => {}
    };
    const client = {
      info: { wid: { _serialized: ownerWid } },
      getContactById: async () => ({ name: 'করিম' })
    };
    await handleMessageCreate({ msg: msgBill, client, db });

    // Now send !due in self-chat
    const msgDue = {
      fromMe: true,
      body: '!due',
      to: ownerWid,
      reply: (text) => { replyMessage = text; }
    };

    const res = await handleMessageCreate({ msg: msgDue, client, db });
    assert.strictEqual(res.action, 'RESPONDED_DUE_LIST');
    assert.ok(replyMessage.includes('8801712345678 (করিম): ৫০০ টাকা'));
  });

  it('replies with due list when !due command sent to self-chat with multi-device companion ID (:1@c.us)', async () => {
    const db = initDb(':memory:');
    let sentMessage = '';
    let targetRecipient = '';
    const client = {
      info: { wid: { _serialized: '8801999999999:1@c.us', user: '8801999999999' } },
      sendMessage: async (to, text) => {
        targetRecipient = to;
        sentMessage = text;
      }
    };
    const msg = {
      fromMe: true,
      body: '!due',
      to: '8801999999999@c.us',
      from: '8801999999999:1@c.us',
      id: { remote: '8801999999999@c.us' },
      reply: (text) => { sentMessage = text; }
    };

    const res = await handleMessageCreate({ msg, client, db });
    assert.strictEqual(res.action, 'RESPONDED_DUE_LIST');
    assert.ok(sentMessage.includes('বর্তমানে কোনো গ্রাহকের বকেয়া নেই'));
    assert.strictEqual(targetRecipient, '8801999999999@c.us');
  });

  it('replies with due list when !due is sent from phone in self-chat where fromMe might be false in sync', async () => {
    const db = initDb(':memory:');
    let sentMessage = '';
    const client = {
      info: { wid: { _serialized: '8801999999999:2@c.us', user: '8801999999999' } },
      sendMessage: async (to, text) => {
        sentMessage = text;
      }
    };
    const msg = {
      fromMe: false,
      body: '!due',
      to: '8801999999999@c.us',
      from: '8801999999999@c.us',
      id: { remote: '8801999999999@c.us' }
    };

    const res = await handleMessageCreate({ msg, client, db });
    assert.strictEqual(res.action, 'RESPONDED_DUE_LIST');
    assert.ok(sentMessage.includes('বর্তমানে কোনো গ্রাহকের বকেয়া নেই'));
  });

  it('replies with help menu when "help" or "menu" sent to self-chat', async () => {
    const db = initDb(':memory:');
    let sentMessage = '';
    const client = {
      info: { wid: { _serialized: '8801999999999@c.us', user: '8801999999999' } },
      sendMessage: async (to, text) => {
        sentMessage = text;
      }
    };
    const msg = {
      fromMe: true,
      body: 'help',
      to: '8801999999999@c.us',
      id: { remote: '8801999999999@c.us' }
    };

    const res = await handleMessageCreate({ msg, client, db });
    assert.strictEqual(res.action, 'RESPONDED_HELP');
    assert.ok(sentMessage.includes('মুন্নিসফট বট সেলফ-চ্যাট কমান্ড'));
    assert.ok(sentMessage.includes('due'));
    assert.ok(sentMessage.includes('video'));
  });

  it('replies with bot status when "status" or "ping" sent to self-chat', async () => {
    const db = initDb(':memory:');
    const { recordBotState } = require('../src/db');
    recordBotState(db, 'ONLINE');
    let sentMessage = '';
    const client = {
      info: { wid: { _serialized: '8801999999999@c.us', user: '8801999999999' } },
      sendMessage: async (to, text) => {
        sentMessage = text;
      }
    };
    const msg = {
      fromMe: true,
      body: 'ping',
      to: '8801999999999@c.us',
      id: { remote: '8801999999999@c.us' }
    };

    const res = await handleMessageCreate({ msg, client, db });
    assert.strictEqual(res.action, 'RESPONDED_STATUS');
    assert.ok(sentMessage.includes('মুন্নিসফট বট স্ট্যাটাস'));
    assert.ok(sentMessage.includes('ONLINE'));
  });

  it('replies with stats summary when "stats" sent to self-chat', async () => {
    const db = initDb(':memory:');
    let sentMessage = '';
    const client = {
      info: { wid: { _serialized: '8801999999999@c.us', user: '8801999999999' } },
      sendMessage: async (to, text) => {
        sentMessage = text;
      }
    };
    const msg = {
      fromMe: true,
      body: 'stats',
      to: '8801999999999@c.us',
      id: { remote: '8801999999999@c.us' }
    };

    const res = await handleMessageCreate({ msg, client, db });
    assert.strictEqual(res.action, 'RESPONDED_STATS');
    assert.ok(sentMessage.includes('আজকের লেজার সারসংক্ষেপ'));
    assert.ok(sentMessage.includes('মোট বকেয়া'));
  });

  it('replies with command guidance when unrecognized message sent to self-chat', async () => {
    const db = initDb(':memory:');
    let sentMessage = '';
    const client = {
      info: { wid: { _serialized: '8801999999999@c.us', user: '8801999999999' } },
      sendMessage: async (to, text) => {
        sentMessage = text;
      }
    };
    const msg = {
      fromMe: true,
      body: 'hello what can you do',
      to: '8801999999999@c.us',
      id: { remote: '8801999999999@c.us' }
    };

    const res = await handleMessageCreate({ msg, client, db });
    assert.strictEqual(res.action, 'RESPONDED_UNKNOWN_SELF_COMMAND');
    assert.ok(sentMessage.includes('কমান্ড বুঝতে পারিনি'));
    assert.ok(sentMessage.includes('help'));
  });

  it('does not treat outgoing escalation message to VE3 as self-chat, even with LID remote and isMe contact', async () => {
    const db = initDb(':memory:');
    let sentMessage = '';
    const client = {
      myLid: '96950900789260@lid',
      info: { wid: { _serialized: '8801340517587@c.us', user: '8801340517587' } },
      sendMessage: async (to, text) => {
        sentMessage = text;
      }
    };
    const msgVe3 = {
      fromMe: true,
      to: '8801831366604@c.us',
      from: '8801340517587@c.us',
      id: { remote: '150414083264675@lid', _serialized: 'VE3_OUTBOUND_123' },
      body: '[সহায়তা প্রয়োজন / Customer Escalation]\nগ্রাহক: +120363229586789471 (Dhaka Post)\nমেসেজ: https://www.dhakapost.com/sports/492316',
      getContact: async () => ({ isMe: true })
    };

    const res = await handleMessageCreate({ msg: msgVe3, client, db });
    assert.strictEqual(res.action, 'IGNORED_UNMATCHED');
    assert.strictEqual(sentMessage, '');
  });

  it('ignores bot-generated system messages in self-chat to prevent echo loops', async () => {
    const db = initDb(':memory:');
    let sentMessage = '';
    const client = {
      myLid: '96950900789260@lid',
      info: { wid: { _serialized: '8801340517587@c.us', user: '8801340517587' } },
      sendMessage: async (to, text) => {
        sentMessage = text;
      }
    };
    const msgEcho = {
      fromMe: true,
      to: '96950900789260@lid',
      id: { remote: '96950900789260@lid', _serialized: 'BOT_REPLY_123' },
      body: 'ℹ️ কমান্ড বুঝতে পারিনি: "foo"\n\nউপলব্ধ কমান্ড তালিকা দেখতে *help* লিখুন'
    };

    const res = await handleMessageCreate({ msg: msgEcho, client, db });
    assert.strictEqual(res.action, 'IGNORED_SELF_BOT_MESSAGE');
    assert.strictEqual(sentMessage, '');
  });

  it('detects self-chat correctly when chat remote is an @lid JID matching client.myLid', async () => {
    const db = initDb(':memory:');
    let sentMessage = '';
    let targetRecipient = '';
    const client = {
      myLid: '123456789012345@lid',
      info: { wid: { _serialized: '8801999999999@c.us', user: '8801999999999' } },
      sendMessage: async (to, text) => {
        targetRecipient = to;
        sentMessage = text;
      }
    };
    const msg = {
      fromMe: true,
      body: 'due',
      to: '123456789012345@lid',
      id: { remote: '123456789012345@lid' }
    };

    const res = await handleMessageCreate({ msg, client, db });
    assert.strictEqual(res.action, 'RESPONDED_DUE_LIST');
    assert.ok(sentMessage.includes('বর্তমানে কোনো গ্রাহকের বকেয়া নেই'));
    assert.strictEqual(targetRecipient, '123456789012345@lid');
  });

  it('strictly strips only trailing @c.us suffix from recipient JID', async () => {
    const db = initDb(':memory:');
    const msg = {
      fromMe: true,
      body: 'বিল ১০০ টাকা',
      to: '8801712345678@c.us',
      reply: () => {}
    };
    const client = {
      info: { wid: { _serialized: '8801999999999@c.us' } },
      getContactById: async () => null
    };

    const res = await handleMessageCreate({ msg, client, db });
    assert.strictEqual(res.details.phone, '8801712345678');
  });

  it('resolves actual phone number from @lid recipient using client.getContactLidAndPhone', async () => {
    const db = initDb(':memory:');
    const msg = {
      fromMe: true,
      body: 'বিল ৫০০ টাকা',
      to: '149181746389200@lid',
      reply: () => {}
    };
    const client = {
      info: { wid: { _serialized: '8801999999999@c.us', user: '8801999999999' } },
      getContactLidAndPhone: async (lid) => {
        return [{ lid: '149181746389200@lid', pn: '8801712345678@c.us' }];
      },
      getContactById: async () => ({ name: 'Preenan' })
    };

    const res = await handleMessageCreate({ msg, client, db });
    assert.strictEqual(res.action, 'RECORDED_BILL');
    assert.strictEqual(res.details.phone, '8801712345678');
  });

  it('resolves actual phone number from @lid recipient using getContactById fallback', async () => {
    const db = initDb(':memory:');
    const msg = {
      fromMe: true,
      body: 'বিল ৩০০ টাকা',
      to: '149181746389200@lid',
      reply: () => {}
    };
    const client = {
      info: { wid: { _serialized: '8801999999999@c.us', user: '8801999999999' } },
      getContactLidAndPhone: async () => [],
      getContactById: async () => ({ number: '8801812345678', name: 'User' })
    };

    const res = await handleMessageCreate({ msg, client, db });
    assert.strictEqual(res.action, 'RECORDED_BILL');
    assert.strictEqual(res.details.phone, '8801812345678');
  });

  it('auto-migrates existing transaction with LID identifier when real phone is resolved', async () => {
    const db = initDb(':memory:');
    const { recordTransaction, getCustomerSummary } = require('../src/db');

    // Simulate prior bill stored under LID
    recordTransaction(db, {
      phone: '149181746389200@lid',
      name: 'Preenan',
      type: 'BILL',
      amount: 34,
      rawText: 'বিল ৩৪ টাকা'
    });

    // Now payment arrives with LID, but resolved to real phone number
    const msg = {
      fromMe: true,
      body: '৩৪ টাকা পেয়েছি, ধন্যবাদ',
      to: '149181746389200@lid',
      reply: () => {}
    };
    const client = {
      info: { wid: { _serialized: '8801999999999@c.us', user: '8801999999999' } },
      getContactLidAndPhone: async () => [{ lid: '149181746389200@lid', pn: '8801712345678@c.us' }],
      getContactById: async () => ({ name: 'Preenan' })
    };

    const res = await handleMessageCreate({ msg, client, db });
    assert.strictEqual(res.action, 'RECORDED_PAYMENT');
    assert.strictEqual(res.details.phone, '8801712345678');

    // Both bill and payment should now be merged under 8801712345678
    const summary = getCustomerSummary(db, '8801712345678');
    assert.ok(summary);
    assert.strictEqual(summary.total_bill, 34);
    assert.strictEqual(summary.total_paid, 34);
    assert.strictEqual(summary.due_amount, 0);

    // Old LID record should be gone
    assert.strictEqual(getCustomerSummary(db, '149181746389200@lid'), null);
  });

  describe('Audio Document Duration Handling', () => {
    function createWavBuffer(durationSeconds = 1) {
      const sampleRate = 8000;
      const numChannels = 1;
      const bitsPerSample = 8;
      const dataSize = Math.round(durationSeconds * sampleRate * numChannels * (bitsPerSample / 8));
      const buffer = Buffer.alloc(44 + dataSize);

      buffer.write('RIFF', 0);
      buffer.writeUInt32LE(36 + dataSize, 4);
      buffer.write('WAVE', 8);
      buffer.write('fmt ', 12);
      buffer.writeUInt32LE(16, 16);
      buffer.writeUInt16LE(1, 20);
      buffer.writeUInt16LE(numChannels, 22);
      buffer.writeUInt32LE(sampleRate, 24);
      buffer.writeUInt32LE(sampleRate * numChannels * (bitsPerSample / 8), 28);
      buffer.writeUInt16LE(numChannels * (bitsPerSample / 8), 32);
      buffer.writeUInt16LE(bitsPerSample, 34);
      buffer.write('data', 36);
      buffer.writeUInt32LE(dataSize, 40);

      return buffer;
    }

    it('calculates duration, records bill in DB, and sends bill message when outgoing audio document is sent', async () => {
      const db = initDb(':memory:');
      const wavBuffer = createWavBuffer(135); // 2 minutes 15 seconds -> 2.5 min = 125 Taka
      let sentTo = null;
      let sentMessage = null;

      const client = {
        info: { wid: { _serialized: '8801999999999@c.us', user: '8801999999999' } },
        sendMessage: async (to, text) => {
          sentTo = to;
          sentMessage = text;
          return { id: { _serialized: `true_${to}_msg1` } };
        }
      };

      const msg = {
        fromMe: true,
        hasMedia: true,
        type: 'document',
        isVoice: false,
        mimetype: 'audio/wav',
        filename: 'recording.wav',
        to: '8801712345678@c.us',
        id: { remote: '8801712345678@c.us' },
        downloadMedia: async () => ({
          data: wavBuffer.toString('base64'),
          mimetype: 'audio/wav',
          filename: 'recording.wav'
        })
      };

      const res = await handleMessageCreate({ msg, client, db });
      assert.strictEqual(res.action, 'SENT_AUDIO_BILL');
      assert.strictEqual(sentTo, '8801712345678@c.us');
      assert.strictEqual(sentMessage, 'বিল ১২৫ টাকা');
      assert.strictEqual(res.details.billAmount, 125);
      assert.strictEqual(res.details.dueAmount, 125);

      // Verify transaction recorded in SQLite
      const dues = getDueList(db);
      assert.strictEqual(dues.length, 1);
      assert.strictEqual(dues[0].phone_number, '8801712345678');
      assert.strictEqual(dues[0].due_amount, 125);

      const tx = db.prepare('SELECT * FROM transactions WHERE phone_number = ?').get('8801712345678');
      assert.strictEqual(tx.job_type, 'voice');
      assert.strictEqual(tx.duration_seconds, 135);
    });

    it('prevents duplicate recording when auto-sent bill message echoes back on message_create', async () => {
      const db = initDb(':memory:');
      const client = {
        info: { wid: { _serialized: '8801999999999@c.us', user: '8801999999999' } },
        sendMessage: async (to, text) => ({
          id: { _serialized: 'true_8801712345678@c.us_sentAuto999', id: 'sentAuto999' }
        })
      };

      // 1. Send outgoing audio document of 90s (1:30 -> 2 min = 100 Taka)
      const audioMsg = {
        fromMe: true,
        hasMedia: true,
        type: 'document',
        isVoice: false,
        filename: 'recording.mp3',
        duration: 90,
        to: '8801712345678@c.us',
        id: { remote: '8801712345678@c.us' },
        downloadMedia: async () => {
          throw new Error('r: r');
        }
      };

      const resAudio = await handleMessageCreate({ msg: audioMsg, client, db });
      assert.strictEqual(resAudio.action, 'SENT_AUDIO_BILL');
      assert.strictEqual(resAudio.details.billAmount, 100);

      // Verify exactly 100 Taka due
      let dues = getDueList(db);
      assert.strictEqual(dues.length, 1);
      assert.strictEqual(dues[0].due_amount, 100);

      // 2. Simulate echo of the sent message arriving on message_create
      const echoMsg = {
        fromMe: true,
        body: 'বিল ১০০ টাকা',
        to: '8801712345678@c.us',
        id: {
          _serialized: 'true_8801712345678@c.us_sentAuto999',
          id: 'sentAuto999',
          remote: '8801712345678@c.us'
        }
      };

      const resEcho = await handleMessageCreate({ msg: echoMsg, client, db });
      assert.strictEqual(resEcho.action, 'IGNORED_ECHO_AUTO_BILL');

      // Verify ledger was NOT duplicated (still 100 Taka, not 200)
      dues = getDueList(db);
      assert.strictEqual(dues.length, 1);
      assert.strictEqual(dues[0].due_amount, 100);
    });

    it('ignores outgoing voice note / ptt and does not calculate duration', async () => {
      const db = initDb(':memory:');
      let sendMessageCalled = false;

      const client = {
        info: { wid: { _serialized: '8801999999999@c.us', user: '8801999999999' } },
        sendMessage: async () => {
          sendMessageCalled = true;
        }
      };

      const msg = {
        fromMe: true,
        hasMedia: true,
        type: 'ptt',
        isVoice: true,
        mimetype: 'audio/ogg; codecs=opus',
        to: '8801712345678@c.us'
      };

      const res = await handleMessageCreate({ msg, client, db });
      assert.ok(res.action === 'IGNORED_UNMATCHED' || res.action === 'IGNORED_PTT_TO_CLIENT');
      assert.strictEqual(sendMessageCalled, false);
    });

    it('ignores incoming audio document from customer (fromMe === false)', async () => {
      const db = initDb(':memory:');
      const msg = {
        fromMe: false,
        hasMedia: true,
        type: 'document',
        isVoice: false,
        filename: 'customer_audio.mp3',
        to: '8801999999999@c.us'
      };

      const res = await handleMessageCreate({ msg, client: {}, db });
      assert.strictEqual(res.action, 'IGNORED_NOT_FROM_ME');
    });

    it('ignores outgoing audio document sent in group chat', async () => {
      const db = initDb(':memory:');
      const msg = {
        fromMe: true,
        hasMedia: true,
        type: 'document',
        isVoice: false,
        filename: 'group_audio.mp3',
        to: '123456789-group@g.us',
        id: { remote: '123456789-group@g.us' }
      };

      const res = await handleMessageCreate({ msg, client: {}, db });
      assert.strictEqual(res.action, 'IGNORED_GROUP');
    });

    it('succeeds using direct msg.duration when msg.downloadMedia would fail with "r: r"', async () => {
      const db = initDb(':memory:');
      let sentMessage = null;
      const client = {
        info: { wid: { _serialized: '8801999999999@c.us', user: '8801999999999' } },
        sendMessage: async (to, text) => {
          sentMessage = text;
        }
      };
      const msg = {
        fromMe: true,
        hasMedia: true,
        type: 'document',
        isVoice: false,
        filename: 'sample.mp3',
        duration: 90, // 1 minute 30 seconds -> 2 minutes -> 100 Taka
        to: '8801712345678@c.us',
        id: { remote: '8801712345678@c.us' },
        downloadMedia: async () => {
          throw new Error('r: r');
        }
      };

      const res = await handleMessageCreate({ msg, client, db });
      assert.strictEqual(res.action, 'SENT_AUDIO_BILL');
      assert.strictEqual(sentMessage, 'বিল ১০০ টাকা');
      assert.strictEqual(res.details.duration, 90);
      assert.strictEqual(res.details.billAmount, 100);
      assert.strictEqual(res.details.dueAmount, 100);
    });

    it('succeeds using in-page evaluate duration when msg.downloadMedia throws "r: r"', async () => {
      const db = initDb(':memory:');
      let sentMessage = null;
      const client = {
        info: { wid: { _serialized: '8801999999999@c.us', user: '8801999999999' } },
        pupPage: {
          evaluate: async () => ({ duration: 60 }) // 1 minute -> 50 Taka
        },
        sendMessage: async (to, text) => {
          sentMessage = text;
        }
      };
      const msg = {
        fromMe: true,
        hasMedia: true,
        type: 'document',
        isVoice: false,
        filename: 'voice_file.wav',
        to: '8801712345678@c.us',
        id: { remote: '8801712345678@c.us', _serialized: 'true_8801712345678@c.us_123' },
        downloadMedia: async () => {
          throw new Error('r: r');
        }
      };

      const res = await handleMessageCreate({ msg, client, db });
      assert.strictEqual(res.action, 'SENT_AUDIO_BILL');
      assert.strictEqual(sentMessage, 'বিল ৫০ টাকা');
      assert.strictEqual(res.details.duration, 60);
      assert.strictEqual(res.details.billAmount, 50);
      assert.strictEqual(res.details.dueAmount, 50);
    });
  });

  describe('Message Revocation / Unsend Handling', () => {
    it('getCandidateMessageIds extracts IDs from after and before objects and strings', () => {
      const before = {
        id: { _serialized: 'true_8801712345678@c.us_MSG1', id: 'MSG1' }
      };
      const after = {
        id: { _serialized: 'true_8801712345678@c.us_REVOKE1', id: 'REVOKE1' },
        protocolMessageKey: { _serialized: 'true_8801712345678@c.us_MSG1', id: 'MSG1' }
      };

      const ids = getCandidateMessageIds(after, before);
      assert.ok(ids.includes('true_8801712345678@c.us_MSG1'));
      assert.ok(ids.includes('MSG1'));
      assert.ok(ids.includes('true_8801712345678@c.us_REVOKE1'));
      assert.ok(ids.includes('REVOKE1'));
    });

    it('getCandidateMessageIds handles empty or null inputs safely', () => {
      assert.deepStrictEqual(getCandidateMessageIds(null, null), []);
      assert.deepStrictEqual(getCandidateMessageIds({}, {}), []);
    });

    it('revokes a manual bill transaction and recalculates customer balance', async () => {
      const db = initDb(':memory:');
      const client = {
        info: { wid: { _serialized: '8801999999999@c.us' } },
        getContactById: async () => ({ name: 'Test Customer' })
      };

      // 1. Send manual bill
      const msg = {
        fromMe: true,
        body: 'বিল ৫০০ টাকা',
        to: '8801712345678@c.us',
        id: {
          _serialized: 'true_8801712345678@c.us_3EB0MANUAL500',
          id: '3EB0MANUAL500',
          remote: '8801712345678@c.us'
        }
      };

      const createRes = await handleMessageCreate({ msg, client, db });
      assert.strictEqual(createRes.action, 'RECORDED_BILL');
      assert.strictEqual(createRes.details.dueAmount, 500);

      // Verify transaction in DB has messageId
      const tx = db.prepare('SELECT * FROM transactions WHERE phone_number = ?').get('8801712345678');
      assert.strictEqual(tx.message_id, 'true_8801712345678@c.us_3EB0MANUAL500');

      // 2. Unsend / Revoke message
      const revokePayload = {
        after: {
          protocolMessageKey: {
            id: '3EB0MANUAL500',
            remote: '8801712345678@c.us',
            fromMe: true
          }
        },
        before: undefined // WA Web often has undefined before if uncached
      };

      const revokeRes = await handleMessageRevoke({ ...revokePayload, client, db });
      assert.strictEqual(revokeRes.action, 'REVOKED_TRANSACTION');
      assert.strictEqual(revokeRes.details.type, 'BILL');
      assert.strictEqual(revokeRes.details.amount, 500);
      assert.strictEqual(revokeRes.details.dueAmount, 0);

      // Verify transaction was removed from DB
      const remainingTx = db.prepare('SELECT * FROM transactions WHERE phone_number = ?').all('8801712345678');
      assert.strictEqual(remainingTx.length, 0);
    });

    it('revokes an automated audio bill transaction and recalculates balance', async () => {
      const db = initDb(':memory:');
      let sentBillId = 'true_8801712345678@c.us_3EB0AUTOBILL999';

      const client = {
        info: { wid: { _serialized: '8801999999999@c.us', user: '8801999999999' } },
        pupPage: {
          evaluate: async () => ({ duration: 90 }) // 90s -> 100 Taka
        },
        sendMessage: async (to, text) => ({
          id: {
            _serialized: sentBillId,
            id: '3EB0AUTOBILL999'
          }
        })
      };

      const msg = {
        fromMe: true,
        hasMedia: true,
        type: 'document',
        isVoice: false,
        filename: 'recording.mp3',
        to: '8801712345678@c.us',
        id: { remote: '8801712345678@c.us', _serialized: 'true_8801712345678@c.us_AUDIO_DOC_1' },
        downloadMedia: async () => {
          throw new Error('r: r');
        }
      };

      // 1. Process audio message -> records bill and sends auto-bill message
      const audioRes = await handleMessageCreate({ msg, client, db });
      assert.strictEqual(audioRes.action, 'SENT_AUDIO_BILL');
      assert.strictEqual(audioRes.details.billAmount, 100);
      assert.strictEqual(audioRes.details.dueAmount, 100);

      // Verify transaction in DB has messageId linked to the sent bill message
      const tx = db.prepare('SELECT * FROM transactions WHERE phone_number = ?').get('8801712345678');
      assert.strictEqual(tx.message_id, sentBillId);

      // 2. Unsend / Revoke the auto-sent bill message
      const revokePayload = {
        after: {
          id: { _serialized: 'true_8801712345678@c.us_REVOKE_PROTOCOL_KEY' },
          protocolMessageKey: {
            _serialized: sentBillId,
            id: '3EB0AUTOBILL999'
          }
        },
        before: {
          id: {
            _serialized: sentBillId,
            id: '3EB0AUTOBILL999'
          }
        }
      };

      const revokeRes = await handleMessageRevoke({ ...revokePayload, client, db });
      assert.strictEqual(revokeRes.action, 'REVOKED_TRANSACTION');
      assert.strictEqual(revokeRes.details.amount, 100);
      assert.strictEqual(revokeRes.details.dueAmount, 0);

      // Verify transaction is gone
      const remainingTx = db.prepare('SELECT * FROM transactions WHERE phone_number = ?').all('8801712345678');
      assert.strictEqual(remainingTx.length, 0);
    });

    it('revokes a payment transaction and restores outstanding balance', async () => {
      const db = initDb(':memory:');
      const client = {
        info: { wid: { _serialized: '8801999999999@c.us' } }
      };

      // Send bill of 1000
      await handleMessageCreate({
        msg: {
          fromMe: true,
          body: 'বিল ১০০০ টাকা',
          to: '8801712345678@c.us',
          id: { _serialized: 'BILL_1000' }
        },
        client,
        db
      });

      // Send payment of 400
      await handleMessageCreate({
        msg: {
          fromMe: true,
          body: '৪০০ টাকা পেয়েছি, ধন্যবাদ',
          to: '8801712345678@c.us',
          id: { _serialized: 'PAY_400' }
        },
        client,
        db
      });

      // Due should be 600
      const dues = getDueList(db);
      assert.strictEqual(dues[0].due_amount, 600);

      // Revoke the payment
      const revokeRes = await handleMessageRevoke({
        after: { protocolMessageKey: { id: 'PAY_400' } },
        client,
        db
      });

      assert.strictEqual(revokeRes.action, 'REVOKED_TRANSACTION');
      assert.strictEqual(revokeRes.details.type, 'PAYMENT');
      assert.strictEqual(revokeRes.details.amount, 400);
      assert.strictEqual(revokeRes.details.dueAmount, 1000);

      const duesAfter = getDueList(db);
      assert.strictEqual(duesAfter[0].due_amount, 1000);
    });

    it('returns IGNORED_NO_MATCHING_TRANSACTION when revoked message is not a recorded transaction', async () => {
      const db = initDb(':memory:');
      const revokeRes = await handleMessageRevoke({
        after: { protocolMessageKey: { id: 'RANDOM_CHAT_MSG_123' } },
        client: {},
        db
      });

      assert.strictEqual(revokeRes.action, 'IGNORED_NO_MATCHING_TRANSACTION');
    });

    it('returns IGNORED_NO_MESSAGE_ID when candidate IDs are missing', async () => {
      const db = initDb(':memory:');
      const revokeRes = await handleMessageRevoke({
        after: null,
        before: null,
        client: {},
        db
      });

      assert.strictEqual(revokeRes.action, 'IGNORED_NO_MESSAGE_ID');
    });

    it('setupBotHandlers registers message_revoke_everyone listener on client', () => {
      const { setupBotHandlers } = require('../src/bot');
      const registeredEvents = {};
      const dummyClient = {
        on: (event, handler) => {
          registeredEvents[event] = handler;
        }
      };

      setupBotHandlers({ client: dummyClient, db: initDb(':memory:') });
      assert.ok(typeof registeredEvents['message_revoke_everyone'] === 'function', 'message_revoke_everyone listener should be registered');
    });
  });

  describe('Lead Tracking & Conversion Funnel', () => {
    it('records incoming message from new contact as a lead silently without replying', async () => {
      const db = initDb(':memory:');
      const client = {
        info: { wid: { _serialized: '8801999999999@c.us' } },
        getContactById: async () => ({ name: 'Prospective Client', pushname: 'Prospective Client' })
      };

      const msg = {
        fromMe: false,
        from: '8801755555555@c.us',
        to: '8801999999999@c.us',
        body: 'আসসালামু আলাইকুম, ভয়েস কি রেটে করেন?',
        id: { remote: '8801755555555@c.us' }
      };

      const res = await handleMessageCreate({ msg, client, db });
      assert.strictEqual(res.action, 'RECORDED_NEW_LEAD');
      assert.strictEqual(res.details.phone, '8801755555555');

      // Lead is in database as PENDING
      const lead = db.prepare('SELECT * FROM leads WHERE phone_number = ?').get('8801755555555');
      assert.ok(lead);
      assert.strictEqual(lead.status, 'PENDING');
      assert.ok(lead.first_contact_at);
      assert.strictEqual(lead.first_job_delivered_at, null);

      // Second message from same lead is ignored and does not overwrite first_contact_at
      const msg2 = {
        fromMe: false,
        from: '8801755555555@c.us',
        to: '8801999999999@c.us',
        body: 'রেট কত জানাবেন প্লিজ',
        id: { remote: '8801755555555@c.us' }
      };
      const res2 = await handleMessageCreate({ msg: msg2, client, db });
      assert.strictEqual(res2.action, 'IGNORED_NOT_FROM_ME');
    });

    it('tracks outgoing video document and converts lead to customer upon subsequent bill', async () => {
      const db = initDb(':memory:');
      const client = {
        info: { wid: { _serialized: '8801999999999@c.us' } },
        getContactById: async () => ({ name: 'Video Client' })
      };

      // 1. Inbound lead contact
      await handleMessageCreate({
        msg: {
          fromMe: false,
          from: '8801766666666@c.us',
          to: '8801999999999@c.us',
          body: 'ভিডিও এডিটিং কাজ আছে',
          id: { remote: '8801766666666@c.us' }
        },
        client,
        db
      });

      // 2. Outgoing video dispatch
      await handleMessageCreate({
        msg: {
          fromMe: true,
          to: '8801766666666@c.us',
          id: { remote: '8801766666666@c.us' },
          hasMedia: true,
          type: 'document',
          filename: 'news_report.mp4',
          mimetype: 'video/mp4'
        },
        client,
        db
      });

      // 3. Bill sent for the video
      const billRes = await handleMessageCreate({
        msg: {
          fromMe: true,
          to: '8801766666666@c.us',
          id: { remote: '8801766666666@c.us' },
          body: 'বিল ৫০০ টাকা'
        },
        client,
        db
      });

      assert.strictEqual(billRes.action, 'RECORDED_BILL');

      // Lead is now converted to customer with first_job_type = 'video'
      const lead = db.prepare('SELECT * FROM leads WHERE phone_number = ?').get('8801766666666');
      assert.strictEqual(lead.status, 'CONVERTED');
      assert.strictEqual(lead.first_job_type, 'video');
      assert.ok(lead.first_job_delivered_at);
      assert.ok(lead.conversion_duration_seconds >= 0);

      // Customer summary includes conversion fields
      const { getCustomerSummary } = require('../src/db');
      const summary = getCustomerSummary(db, '8801766666666');
      assert.strictEqual(summary.first_job_type, 'video');
      assert.ok(summary.first_contact_at);
      assert.ok(summary.first_job_delivered_at);
    });

    it('records customerScriptMsgId and va2ForwardMsgId in voice_job_orders when incoming customer voice script is processed', async () => {
      const db = initDb(':memory:');
      setBotSetting(db, 'va2_forward_enabled', true);
      const sentMessages = [];
      const mockClient = {
        info: { wid: { user: '8801340517587' } },
        getContactById: async () => ({ isMyContact: false, name: 'Customer Rahim' }),
        sendMessage: async (jid, text) => {
          sentMessages.push({ jid, text });
          return { id: { _serialized: 'va2-auto-forward-msg-777' } };
        }
      };
      const mockChat = {
        id: { _serialized: '8801711223344@c.us' },
        fetchMessages: async () => [
          { fromMe: false, body: 'ভয়েস দেন: নতুন অফার চলছে দোকানে' }
        ],
        sendMessage: async (text) => {
          sentMessages.push({ jid: 'customer', text });
          return { id: { _serialized: 'ack-ok-id' } };
        }
      };
      const mockMsg = {
        id: { _serialized: 'cust-script-msg-456', id: 'cust-script-msg-456' },
        fromMe: false,
        from: '8801711223344@c.us',
        to: '8801340517587@c.us',
        body: 'ভয়েস দেন: নতুন অফার চলছে দোকানে',
        getChat: async () => mockChat
      };

      const res = await handleMessageCreate({
        msg: mockMsg,
        client: mockClient,
        db,
        classifierFn: async () => ({
          classification: 'VOICE_JOB',
          extracted_script: 'নতুন অফার চলছে দোকানে'
        })
      });

      assert.strictEqual(res?.action, 'VOICE_JOB_DISPATCHED');
      assert.strictEqual(res?.details?.delivered, true);
      assert.strictEqual(res?.details?.va2ForwardMsgId, 'va2-auto-forward-msg-777');

      const orders = db.prepare('SELECT * FROM voice_job_orders WHERE customer_phone = ?').all('8801711223344');
      assert.strictEqual(orders.length, 1);
      const order = orders[0];
      assert.strictEqual(order.customer_script_msg_id, 'cust-script-msg-456');
      assert.strictEqual(order.va2_forward_msg_id, 'va2-auto-forward-msg-777');
      assert.strictEqual(order.script_text, 'নতুন অফার চলছে দোকানে');
      assert.strictEqual(order.status, 'PENDING_VA2');
      db.close();
    });

    it('updates order va2_forward_msg_id when operator sends outgoing message to VA2 matching customer script', async () => {
      const db = initDb(':memory:');
      const order = createVoiceJobOrder(db, {
        customerPhone: '8801799887766',
        customerName: 'Pending Client',
        customerScriptMsgId: 'inbound-cust-msg-001',
        va2ForwardMsgId: null,
        scriptText: 'স্পেশাল কাচ্চি বিরিয়ানি অফার মাত্র ৩৫০ টাকা'
      });
      assert.strictEqual(order.va2_forward_msg_id, null);

      const mockClient = {
        info: { wid: { user: '8801340517587' } },
        getContactById: async () => ({ isMyContact: false, name: 'VA2 Staff' })
      };

      const operatorMsg = {
        id: { _serialized: 'operator-manual-fwd-msg-888', id: 'operator-manual-fwd-msg-888' },
        fromMe: true,
        to: '8801783615366@c.us',
        body: 'স্পেশাল কাচ্চি বিরিয়ানি অফার মাত্র ৩৫০ টাকা'
      };

      const res = await handleMessageCreate({
        msg: operatorMsg,
        client: mockClient,
        db
      });

      assert.strictEqual(res?.action, 'LINKED_MANUAL_VA2_FORWARD');
      assert.strictEqual(res?.details?.orderId, order.order_id);
      assert.strictEqual(res?.details?.va2ForwardMsgId, 'operator-manual-fwd-msg-888');

      const updatedOrder = db.prepare('SELECT * FROM voice_job_orders WHERE order_id = ?').get(order.order_id);
      assert.strictEqual(updatedOrder.va2_forward_msg_id, 'operator-manual-fwd-msg-888');
      db.close();
    });

    it('preserves original customerScriptMsgId when order is confirmed affirmatively after SCRIPT_PENDING_CONFIRMATION', async () => {
      const db = initDb(':memory:');
      setBotSetting(db, 'va2_forward_enabled', true);
      const { schedulePendingConfirmation, clearAllPendingConfirmations } = require('../src/dispatch');
      clearAllPendingConfirmations();
      const sentMessages = [];
      const mockClient = {
        info: { wid: { user: '8801340517587' } },
        getContactById: async () => ({ isMyContact: false, name: 'Affirmative Customer' }),
        sendMessage: async (jid, text) => {
          sentMessages.push({ jid, text });
          return { id: { _serialized: 'va2-affirmative-forward-999' } };
        }
      };
      const mockChat = {
        id: { _serialized: '8801755555555@c.us' },
        fetchMessages: async () => [
          { fromMe: false, body: 'জি' }
        ],
        sendMessage: async (text) => {
          sentMessages.push({ jid: 'customer', text });
          return { id: { _serialized: 'ack-ok-id' } };
        }
      };

      // Step 1: Pre-populate pending confirmation with original script message ID
      schedulePendingConfirmation({
        client: mockClient,
        customerPhone: '8801755555555',
        customerName: 'Affirmative Customer',
        script: 'ধানমন্ডি লেক ভিউ রেস্টুরেন্টের গ্রিল চিকেন অফার',
        customerScriptMsgId: 'original-script-msg-001',
        timeoutMs: 60000
      });

      // Step 2: Customer replies "জি"
      const confirmMsg = {
        id: { _serialized: 'confirm-reply-msg-002', id: 'confirm-reply-msg-002' },
        fromMe: false,
        from: '8801755555555@c.us',
        to: '8801340517587@c.us',
        body: 'জি',
        getChat: async () => mockChat
      };

      const res = await handleMessageCreate({
        msg: confirmMsg,
        client: mockClient,
        db,
        classifierFn: async () => ({ classification: 'OTHER' })
      });

      assert.strictEqual(res?.action, 'VOICE_JOB_DISPATCHED');
      assert.strictEqual(res?.details?.delivered, true);
      assert.strictEqual(res?.details?.va2ForwardMsgId, 'va2-affirmative-forward-999');

      const orders = db.prepare('SELECT * FROM voice_job_orders WHERE customer_phone = ?').all('8801755555555');
      assert.strictEqual(orders.length, 1);
      const order = orders[0];
      // Crucial: customer_script_msg_id MUST be original-script-msg-001, NOT confirm-reply-msg-002!
      assert.strictEqual(order.customer_script_msg_id, 'original-script-msg-001');
      assert.strictEqual(order.va2_forward_msg_id, 'va2-affirmative-forward-999');
      assert.strictEqual(order.script_text, 'ধানমন্ডি লেক ভিউ রেস্টুরেন্টের গ্রিল চিকেন অফার');
      assert.strictEqual(order.status, 'PENDING_VA2');

      clearAllPendingConfirmations();
      db.close();
    });
  });

  describe('VA2 Audio Reply & Dual Delivery', () => {
    function createWavBuffer(durationSeconds = 1) {
      const sampleRate = 8000;
      const numChannels = 1;
      const bitsPerSample = 8;
      const dataSize = Math.round(durationSeconds * sampleRate * numChannels * (bitsPerSample / 8));
      const buffer = Buffer.alloc(44 + dataSize);

      buffer.write('RIFF', 0);
      buffer.writeUInt32LE(36 + dataSize, 4);
      buffer.write('WAVE', 8);
      buffer.write('fmt ', 12);
      buffer.writeUInt32LE(16, 16);
      buffer.writeUInt16LE(1, 20);
      buffer.writeUInt16LE(numChannels, 22);
      buffer.writeUInt32LE(sampleRate, 24);
      buffer.writeUInt32LE(sampleRate * numChannels * (bitsPerSample / 8), 28);
      buffer.writeUInt16LE(numChannels * (bitsPerSample / 8), 32);
      buffer.writeUInt16LE(bitsPerSample, 34);
      buffer.write('data', 36);
      buffer.writeUInt32LE(dataSize, 40);

      return buffer;
    }

    it('VA2 audio reply with Bengali filename forwards directly to customer quoting script message', async () => {
      const db = initDb(':memory:');
      const order = createVoiceJobOrder(db, {
        customerPhone: '8801711223344',
        customerName: 'Rahim',
        customerScriptMsgId: 'cust-script-msg-101',
        va2ForwardMsgId: 'va2-fwd-msg-202',
        scriptText: 'নবাবপুর ফুড সিটির স্পেশাল কাচ্চি বিরিয়ানি',
        headline: 'নবাবপুর ফুড সিটি'
      });

      const sentMessages = [];
      const mockClient = {
        info: { wid: { user: '8801340517587' } },
        sendMessage: async (jid, content, options) => {
          sentMessages.push({ jid, content, options });
          return { id: { _serialized: 'sent-msg-bengali-direct-001' } };
        }
      };

      const mediaPayload = {
        data: Buffer.from('bengali-direct-audio-content').toString('base64'),
        mimetype: 'audio/mp3',
        filename: 'নবাবপুর ফুড সিটি.mp3'
      };

      const va2Msg = {
        id: { _serialized: 'va2-audio-reply-303', id: 'va2-audio-reply-303' },
        fromMe: false,
        from: '8801783615366@c.us',
        to: '8801340517587@c.us',
        hasMedia: true,
        type: 'document',
        filename: 'নবাবপুর ফুড সিটি.mp3',
        mimetype: 'audio/mp3',
        hasQuotedMsg: true,
        getQuotedMessage: async () => ({
          id: { _serialized: 'va2-fwd-msg-202' },
          body: `[নতুন ভয়েস অর্ডার #${order.order_id}]\n\nস্ক্রিপ্ট:\n${order.script_text}`
        }),
        downloadMedia: async () => mediaPayload
      };

      const res = await handleMessageCreate({
        msg: va2Msg,
        client: mockClient,
        db
      });

      assert.strictEqual(res.action, 'DELIVERED_VA2_AUDIO_DIRECT');
      assert.strictEqual(res.details.orderId, order.order_id);
      assert.strictEqual(res.details.customerPhone, '8801711223344');
      assert.strictEqual(res.details.filename, 'নবাবপুর ফুড সিটি.mp3');

      // Check forwarded directly to customer quoting customer_script_msg_id
      assert.strictEqual(sentMessages.length, 1);
      assert.strictEqual(sentMessages[0].jid, '8801711223344@c.us');
      assert.strictEqual(sentMessages[0].options.quotedMessageId, 'cust-script-msg-101');
      assert.strictEqual(sentMessages[0].options.sendMediaAsDocument, true);
      assert.strictEqual(sentMessages[0].content.filename, 'নবাবপুর ফুড সিটি.mp3');

      // Verify DB update
      const updatedOrder = db.prepare('SELECT * FROM voice_job_orders WHERE order_id = ?').get(order.order_id);
      assert.strictEqual(updatedOrder.status, 'DELIVERED');
      assert.strictEqual(updatedOrder.va2_audio_msg_id, 'va2-audio-reply-303');
      assert.strictEqual(updatedOrder.va2_audio_filename, 'নবাবপুর ফুড সিটি.mp3');
      assert.strictEqual(updatedOrder.final_audio_filename, 'নবাবপুর ফুড সিটি.mp3');
      assert.strictEqual(updatedOrder.aircheck_model_used, 'DIRECT_FORWARD');
      assert.ok(updatedOrder.delivered_at);
      db.close();
    });

    it('VA2 audio reply with English filename and Bengali caption does NOT directly forward (checks filename, not caption)', async () => {
      const db = initDb(':memory:');
      const order = createVoiceJobOrder(db, {
        customerPhone: '8801711223399',
        customerName: 'English Filename Bengali Caption Customer',
        customerScriptMsgId: 'cust-script-msg-cap-1',
        va2ForwardMsgId: 'va2-fwd-msg-cap-2',
        scriptText: 'নিউজ স্ক্রিপ্ট টেস্ট',
        headline: 'নিউজ টেস্ট'
      });

      const sentMessages = [];
      const mockClient = {
        sendMessage: async (jid, content, options) => {
          sentMessages.push({ jid, content, options });
          return { id: { _serialized: `sent-${Date.now()}` } };
        }
      };

      const mediaPayload = {
        data: Buffer.from('audio-data-english-filename').toString('base64'),
        mimetype: 'audio/wav',
        filename: 'recording_123.wav'
      };

      const va2Msg = {
        id: { _serialized: 'va2-audio-reply-english-file', id: 'va2-audio-reply-english-file' },
        fromMe: false,
        from: '8801783615366@c.us',
        to: '8801999999999@c.us',
        type: 'document',
        filename: 'recording_123.wav',
        body: 'ভাই অডিওটা হয়েছে একটু চেক করেন', // Bengali caption!
        mimetype: 'audio/wav',
        hasQuotedMsg: true,
        getQuotedMessage: async () => ({
          id: { _serialized: 'va2-fwd-msg-cap-2' },
          body: `[নতুন ভয়েস অর্ডার #${order.order_id}]\n\nস্ক্রিপ্ট:\n${order.script_text}`
        }),
        downloadMedia: async () => mediaPayload
      };

      // When aircheck is disabled/fails, it will ask VA2 to edit manually rather than direct-forwarding to customer
      setBotSetting(db, 'aircheck_enabled', false);

      const res = await handleMessageCreate({
        msg: va2Msg,
        client: mockClient,
        db
      });

      // Must NOT be DELIVERED_VA2_AUDIO_DIRECT
      assert.notStrictEqual(res.action, 'DELIVERED_VA2_AUDIO_DIRECT');
      assert.strictEqual(res.action, 'AIRCHECK_FAILED_NOTIFIED_VA2');

      // Nothing was forwarded to customer
      const customerMsgs = sentMessages.filter(m => m.jid.includes('8801711223399'));
      assert.strictEqual(customerMsgs.length, 0);

      // VA2 was asked to edit manually
      assert.strictEqual(sentMessages.length, 1);
      assert.strictEqual(sentMessages[0].jid, '8801783615366@c.us');
      assert.ok(sentMessages[0].content.includes('এডিট করে'));

      db.close();
    });

    it('VA2 audio reply with Bengali filename forwards audio AND immediately sends bill and records ledger transaction', async () => {
      const db = initDb(':memory:');
      const order = createVoiceJobOrder(db, {
        customerPhone: '8801755443322',
        customerName: 'Rahim Direct',
        customerScriptMsgId: 'cust-script-msg-direct-1',
        va2ForwardMsgId: 'va2-fwd-msg-direct-2',
        scriptText: 'ভয়েস স্ক্রিপ্ট টেস্ট',
        headline: 'ভয়েস স্ক্রিপ্ট'
      });

      const sentMessages = [];
      const mockClient = {
        sendMessage: async (jid, content, options) => {
          sentMessages.push({ jid, content, options });
          return { id: { _serialized: `sent-${Date.now()}` } };
        }
      };

      const va2Msg = {
        id: { _serialized: 'va2-direct-audio-msg-1', id: 'va2-direct-audio-msg-1' },
        fromMe: false,
        from: '8801783615366@c.us',
        to: '8801999999999@c.us',
        body: '',
        filename: 'হরিপুর ইউনিয়ন চেয়ারম্যান (55s).mp3',
        hasMedia: true,
        hasQuotedMsg: true,
        _data: {
          quotedStanzaId: 'va2-fwd-msg-direct-2',
          mimetype: 'audio/mpeg',
          filename: 'হরিপুর ইউনিয়ন চেয়ারম্যান (55s).mp3'
        },
        getQuotedMessage: async () => ({
          id: { _serialized: 'va2-fwd-msg-direct-2', id: 'va2-fwd-msg-direct-2' },
          body: `[নতুন ভয়েস অর্ডার #${order.order_id}]\n\nস্ক্রিপ্ট:\nভয়েস স্ক্রিপ্ট টেস্ট`
        }),
        downloadMedia: async () => ({
          data: Buffer.from('mock-audio-content').toString('base64'),
          mimetype: 'audio/mpeg',
          filename: 'হরিপুর ইউনিয়ন চেয়ারম্যান (55s).mp3'
        })
      };

      const res = await handleMessageCreate({
        msg: va2Msg,
        client: mockClient,
        db,
        getAudioDurationFromBufferFn: async () => 55 // 55s -> 50 BDT
      });

      assert.strictEqual(res.action, 'DELIVERED_VA2_AUDIO_DIRECT');
      assert.strictEqual(res.details.durationSeconds, 55);
      assert.ok(res.details.billResult, 'Bill result should exist');
      assert.strictEqual(res.details.billResult.details.billAmount, 50);
      assert.strictEqual(res.details.billResult.details.billText, 'বিল ৫০ টাকা');

      // Forwarded audio (msg 0) + Automated bill (msg 1)
      assert.strictEqual(sentMessages.length, 2);
      assert.strictEqual(sentMessages[0].jid, '8801755443322@c.us');
      assert.strictEqual(sentMessages[0].content.filename, 'হরিপুর ইউনিয়ন চেয়ারম্যান (55s).mp3');

      assert.strictEqual(sentMessages[1].jid, '8801755443322@c.us');
      assert.strictEqual(sentMessages[1].content, 'বিল ৫০ টাকা');

      // Verify ledger transaction & due amount
      const dueList = getDueList(db);
      const customerDue = dueList.find(c => c.phone_number === '8801755443322');
      assert.ok(customerDue, 'Customer due should exist');
      assert.strictEqual(customerDue.due_amount, 50);

      const updatedOrder = getVoiceJobOrder(db, order.order_id);
      assert.strictEqual(updatedOrder.clean_duration_seconds, 55);
      assert.strictEqual(updatedOrder.status, 'DELIVERED');
      db.close();
    });

    it('VA2 audio reply with English filename runs AirCheck, renames with headline + duration, and delivers quoted reply to both customer and VA2', async () => {
      const db = initDb(':memory:');
      const order = createVoiceJobOrder(db, {
        customerPhone: '8801799887766',
        customerName: 'Karim',
        customerScriptMsgId: 'cust-script-msg-505',
        va2ForwardMsgId: 'va2-fwd-msg-606',
        scriptText: 'স্পেশাল কাচ্চি অফার',
        headline: 'স্পেশাল কাচ্চি অফার'
      });

      const sentMessages = [];
      const mockClient = {
        info: { wid: { user: '8801340517587' } },
        sendMessage: async (jid, content, options) => {
          sentMessages.push({ jid, content, options });
          return { id: { _serialized: `sent-${Date.now()}` } };
        }
      };

      const wavBuffer = createWavBuffer(83); // 83 seconds -> 1m 23s
      const va2Msg = {
        id: { _serialized: 'va2-audio-reply-707', id: 'va2-audio-reply-707' },
        fromMe: false,
        from: '8801783615366@c.us',
        to: '8801340517587@c.us',
        hasMedia: true,
        type: 'document',
        filename: 'voice1.wav',
        mimetype: 'audio/wav',
        hasQuotedMsg: true,
        getQuotedMessage: async () => ({
          id: { _serialized: 'va2-fwd-msg-606' },
          body: `[নতুন ভয়েস অর্ডার #${order.order_id}]\n\nস্ক্রিপ্ট:\n${order.script_text}`
        }),
        downloadMedia: async () => ({
          data: wavBuffer.toString('base64'),
          mimetype: 'audio/wav',
          filename: 'voice1.wav'
        })
      };

      const res = await handleMessageCreate({
        msg: va2Msg,
        client: mockClient,
        db,
        cleanVoiceoverAudioFn: async ({ audioBuffer }) => ({
          cleanBuffer: audioBuffer,
          durationSeconds: 83,
          cutsCount: 1,
          modelUsed: 'gemini-3.8-flash',
          cuts: [{ cutStartTime: 10, cutEndTime: 15 }]
        })
      });

      assert.strictEqual(res.action, 'DELIVERED_VA2_AUDIO_AIRCHECK');
      assert.strictEqual(res.details.orderId, order.order_id);
      assert.strictEqual(res.details.customerPhone, '8801799887766');
      assert.strictEqual(res.details.finalFilename, 'স্পেশাল কাচ্চি অফার (1m 23s).wav');
      assert.strictEqual(res.details.durationSeconds, 83);
      assert.strictEqual(res.details.cutsCount, 1);

      // Check delivery (Customer audio + VA2 audio + Customer bill)
      assert.strictEqual(sentMessages.length, 3);

      // Delivery 1: To Customer quoting cust-script-msg-505
      assert.strictEqual(sentMessages[0].jid, '8801799887766@c.us');
      assert.strictEqual(sentMessages[0].options.quotedMessageId, 'cust-script-msg-505');
      assert.strictEqual(sentMessages[0].options.sendMediaAsDocument, true);
      assert.strictEqual(sentMessages[0].content.filename, 'স্পেশাল কাচ্চি অফার (1m 23s).wav');

      // Delivery 2: To VA2 quoting va2-fwd-msg-606
      assert.strictEqual(sentMessages[1].jid, '8801783615366@c.us');
      assert.strictEqual(sentMessages[1].options.quotedMessageId, 'va2-fwd-msg-606');
      assert.strictEqual(sentMessages[1].options.sendMediaAsDocument, true);
      assert.strictEqual(sentMessages[1].content.filename, 'স্পেশাল কাচ্চি অফার (1m 23s).wav');

      // Delivery 3: Bill to Customer
      assert.strictEqual(sentMessages[2].jid, '8801799887766@c.us');
      assert.strictEqual(sentMessages[2].content, 'বিল ১০০ টাকা');

      // Verify customer due recorded in ledger
      const dueList = getDueList(db);
      const customerDue = dueList.find(c => c.phone_number === '8801799887766');
      assert.ok(customerDue, 'Customer due should exist in ledger');
      assert.strictEqual(customerDue.due_amount, 100);

      // Verify DB update
      const updatedOrder = db.prepare('SELECT * FROM voice_job_orders WHERE order_id = ?').get(order.order_id);
      assert.strictEqual(updatedOrder.status, 'DELIVERED');
      assert.strictEqual(updatedOrder.va2_audio_msg_id, 'va2-audio-reply-707');
      assert.strictEqual(updatedOrder.va2_audio_filename, 'voice1.wav');
      assert.strictEqual(updatedOrder.final_audio_filename, 'স্পেশাল কাচ্চি অফার (1m 23s).wav');
      assert.strictEqual(updatedOrder.clean_duration_seconds, 83);
      assert.strictEqual(updatedOrder.cuts_applied_count, 1);
      assert.strictEqual(updatedOrder.aircheck_model_used, 'gemini-3.8-flash');
      assert.ok(updatedOrder.delivered_at);
      db.close();
    });

    it('VA2 audio reply when no pending order exists is safely ignored', async () => {
      const db = initDb(':memory:');
      const sentMessages = [];
      const mockClient = {
        info: { wid: { user: '8801340517587' } },
        sendMessage: async (jid, content, options) => {
          sentMessages.push({ jid, content, options });
          return { id: { _serialized: 'some-id' } };
        }
      };

      const va2Msg = {
        id: { _serialized: 'va2-audio-reply-unmatched', id: 'va2-audio-reply-unmatched' },
        fromMe: false,
        from: '8801783615366@c.us',
        to: '8801340517587@c.us',
        hasMedia: true,
        type: 'audio',
        mimetype: 'audio/mp3',
        filename: 'unmatched.mp3',
        hasQuotedMsg: true,
        quotedMsgId: 'unknown-script-msg-id',
        getQuotedMessage: async () => ({ id: { _serialized: 'unknown-script-msg-id' } }),
        downloadMedia: async () => ({
          data: Buffer.from('unmatched-audio').toString('base64'),
          mimetype: 'audio/mp3'
        })
      };

      const res = await handleMessageCreate({
        msg: va2Msg,
        client: mockClient,
        db
      });

      assert.strictEqual(res.action, 'IGNORED_VA2_AUDIO_NO_ORDER');
      assert.strictEqual(sentMessages.length, 0);
      db.close();
    });

    it('VA2 audio reply without quote is ignored (must be reply to script)', async () => {
      const db = initDb(':memory:');
      createVoiceJobOrder(db, {
        customerPhone: '8801811223344',
        customerName: 'Pending Customer',
        customerScriptMsgId: 'script-msg-888',
        va2ForwardMsgId: 'va2-msg-999',
        scriptText: 'নতুন মেগা সেল অফার',
        headline: 'মেগা সেল অফার'
      });

      const sentMessages = [];
      const mockClient = {
        info: { wid: { user: '8801340517587' } },
        sendMessage: async (jid, content, options) => {
          sentMessages.push({ jid, content, options });
          return { id: { _serialized: 'sent-fallback-fwd' } };
        }
      };

      // Inbound audio from VA2 without any quoted message
      const va2Msg = {
        id: { _serialized: 'va2-unquoted-audio', id: 'va2-unquoted-audio' },
        fromMe: false,
        from: '8801783615366@c.us',
        to: '8801340517587@c.us',
        hasMedia: true,
        type: 'document',
        filename: 'মেগা সেল অফার.mp3',
        mimetype: 'audio/mp3',
        hasQuotedMsg: false
      };

      const res = await handleMessageCreate({
        msg: va2Msg,
        client: mockClient,
        db
      });

      assert.strictEqual(res.action, 'IGNORED_VA2_UNQUOTED_AUDIO');
      assert.strictEqual(sentMessages.length, 0);
      db.close();
    });

    it('VA2 audio reply from multi-device LID matching cached staff_lids is recognized and delivered', async () => {
      const { cacheStaffLid } = require('../src/db');
      const db = initDb(':memory:');
      cacheStaffLid(db, 'VA2', '8801783615366', '123456789012345@lid');

      const order = createVoiceJobOrder(db, {
        customerPhone: '8801700112233',
        customerName: 'LID Customer',
        customerScriptMsgId: 'script-msg-lid',
        va2ForwardMsgId: 'va2-msg-lid',
        scriptText: 'স্পেশাল টেস্ট স্ক্রিপ্ট',
        headline: 'স্পেশাল টেস্ট'
      });

      const sentMessages = [];
      const mockClient = {
        info: { wid: { user: '8801340517587' } },
        sendMessage: async (jid, content, options) => {
          sentMessages.push({ jid, content, options });
          return { id: { _serialized: 'lid-delivery-ack' } };
        }
      };

      // Message from VA2 with LID as sender quoting script
      const va2Msg = {
        id: { _serialized: 'va2-lid-msg-id', id: 'va2-lid-msg-id', remote: '123456789012345@lid' },
        fromMe: false,
        from: '123456789012345@lid',
        to: '8801340517587@c.us',
        hasMedia: true,
        type: 'document',
        filename: 'স্পেশাল টেস্ট.mp3',
        mimetype: 'audio/mp3',
        hasQuotedMsg: true,
        quotedMsgId: 'va2-msg-lid',
        getQuotedMessage: async () => ({
          id: { _serialized: 'va2-msg-lid' },
          body: `[নতুন ভয়েস অর্ডার #${order.order_id}]\n\nস্ক্রিপ্ট:\n${order.script_text}`
        }),
        downloadMedia: async () => ({
          data: Buffer.from('audio-data-lid').toString('base64'),
          mimetype: 'audio/mp3',
          filename: 'স্পেশাল টেস্ট.mp3'
        })
      };

      const res = await handleMessageCreate({
        msg: va2Msg,
        client: mockClient,
        db
      });

      assert.strictEqual(res.action, 'DELIVERED_VA2_AUDIO_DIRECT');
      assert.strictEqual(res.details.orderId, order.order_id);
      assert.strictEqual(sentMessages[0].jid, '8801700112233@c.us');
      db.close();
    });

    it('VA2 voice note (type === ptt, isVoice === true) is strictly ignored', async () => {
      const db = initDb(':memory:');
      createVoiceJobOrder(db, {
        customerPhone: '8801799001122',
        customerName: 'Voice Note Customer',
        customerScriptMsgId: 'script-msg-ptt',
        va2ForwardMsgId: 'va2-msg-ptt',
        scriptText: 'ভয়েস নোট টেস্ট স্ক্রিপ্ট',
        headline: 'ভয়েস নোট টেস্ট'
      });

      const sentMessages = [];
      const mockClient = {
        info: { wid: { user: '8801340517587' } },
        sendMessage: async (jid, content, options) => {
          sentMessages.push({ jid, content, options });
          return { id: { _serialized: 'ptt-delivery-ack' } };
        }
      };

      // Voice note message (Push To Talk / PTT)
      const va2Msg = {
        id: { _serialized: 'va2-ptt-msg-id', id: 'va2-ptt-msg-id' },
        fromMe: false,
        from: '8801783615366@c.us',
        to: '8801340517587@c.us',
        hasMedia: true,
        type: 'ptt',
        isVoice: true,
        mimetype: 'audio/ogg; codecs=opus',
        hasQuotedMsg: true,
        quotedMsgId: 'va2-msg-ptt'
      };

      const res = await handleMessageCreate({
        msg: va2Msg,
        client: mockClient,
        db
      });

      assert.strictEqual(res.action, 'IGNORED_VA2_PTT');
      assert.strictEqual(sentMessages.length, 0);
      db.close();
    });

    it('VA2 audio reply with quote in _data.quotedStanzaId when hasQuotedMsg is false is recognized and delivered', async () => {
      const db = initDb(':memory:');
      const order = createVoiceJobOrder(db, {
        customerPhone: '8801711223344',
        customerName: 'Audio Customer',
        customerScriptMsgId: 'cust-script-1',
        va2ForwardMsgId: 'script-stanza-999',
        scriptText: 'টেস্ট স্ক্রিপ্ট টেক্সট',
        headline: 'টেস্ট স্ক্রিপ্ট'
      });

      const sentMessages = [];
      const mockClient = {
        info: { wid: { user: '8801340517587' } },
        sendMessage: async (jid, content, options) => {
          sentMessages.push({ jid, content, options });
          return { id: { _serialized: 'ack-999' } };
        }
      };

      const va2Msg = {
        id: { _serialized: 'va2-audio-reply-1', id: 'va2-audio-reply-1' },
        fromMe: false,
        from: '8801783615366@c.us',
        to: '8801340517587@c.us',
        hasMedia: true,
        type: 'document',
        filename: 'ভয়েস ফাইনাল.mp3',
        mimetype: 'audio/mp3',
        hasQuotedMsg: false, // WhatsApp Web had not set hasQuotedMsg
        _data: {
          quotedStanzaId: 'script-stanza-999',
          quotedMsg: {
            body: `[নতুন ভয়েস অর্ডার #${order.order_id}]\n\nস্ক্রিপ্ট:\n${order.script_text}`
          }
        },
        downloadMedia: async () => ({
          data: Buffer.from('mock-audio').toString('base64'),
          mimetype: 'audio/mp3',
          filename: 'ভয়েস ফাইনাল.mp3'
        })
      };

      const res = await handleMessageCreate({
        msg: va2Msg,
        client: mockClient,
        db
      });

      assert.strictEqual(res.action, 'DELIVERED_VA2_AUDIO_DIRECT');
      assert.strictEqual(sentMessages.length, 1);
      assert.strictEqual(sentMessages[0].jid, '8801711223344@c.us');
      db.close();
    });

    it('VA2 audio reply matches order by quoted Order ID when va2_forward_msg_id was null in DB', async () => {
      const db = initDb(':memory:');
      const order = createVoiceJobOrder(db, {
        customerPhone: '8801605154774',
        customerName: 'Preenan',
        customerScriptMsgId: 'cust-script-2',
        va2ForwardMsgId: null, // null in database!
        scriptText: 'পবা উপজেলার ৪ নং হরিপুর ইউনিয়ন চেয়ারম্যান',
        headline: 'হরিপুর ইউনিয়ন'
      });

      const sentMessages = [];
      const mockClient = {
        info: { wid: { user: '8801340517587' } },
        sendMessage: async (jid, content, options) => {
          sentMessages.push({ jid, content, options });
          return { id: { _serialized: 'ack-preenan' } };
        }
      };

      const va2Msg = {
        id: { _serialized: 'va2-audio-reply-preenan', id: 'va2-audio-reply-preenan' },
        fromMe: false,
        from: '8801783615366@c.us',
        to: '8801340517587@c.us',
        hasMedia: true,
        type: 'document',
        filename: 'হরিপুর ভয়েস ফাইনাল.mp3',
        mimetype: 'audio/mp3',
        hasQuotedMsg: true,
        _data: {
          quotedStanzaId: 'some-new-quoted-id',
          quotedMsg: {
            body: `[নতুন ভয়েস অর্ডার #${order.order_id}]\n\nস্ক্রিপ্ট:\nপবা উপজেলার ৪ নং হরিপুর ইউনিয়ন চেয়ারম্যান`
          }
        },
        getQuotedMessage: async () => {
          throw new Error('Puppeteer execution context was destroyed');
        },
        downloadMedia: async () => ({
          data: Buffer.from('mock-audio').toString('base64'),
          mimetype: 'audio/mp3',
          filename: 'হরিপুর ভয়েস ফাইনাল.mp3'
        })
      };

      const res = await handleMessageCreate({
        msg: va2Msg,
        client: mockClient,
        db
      });

      assert.strictEqual(res.action, 'DELIVERED_VA2_AUDIO_DIRECT');
      assert.strictEqual(sentMessages.length, 1);
      assert.strictEqual(sentMessages[0].jid, '8801605154774@c.us');

      // Verify that the null va2_forward_msg_id in order was updated!
      const updatedOrder = getVoiceJobOrder(db, order.order_id);
      assert.strictEqual(updatedOrder.va2_forward_msg_id, 'some-new-quoted-id');
      assert.strictEqual(updatedOrder.status, 'DELIVERED');
      db.close();
    });

    it('outgoing forward message with [নতুন ভয়েস অর্ডার] links msgId to order', async () => {
      const db = initDb(':memory:');
      const order = createVoiceJobOrder(db, {
        customerPhone: '8801605154774',
        customerName: 'Preenan',
        customerScriptMsgId: 'cust-script-3',
        va2ForwardMsgId: null,
        scriptText: 'হরিপুর ইউনিয়ন নির্বাচন সংক্রান্ত স্ক্রিপ্ট',
        headline: 'হরিপুর ইউনিয়ন'
      });

      const forwardMsg = {
        id: { _serialized: 'true_8801783615366@c.us_FORW12345', id: 'FORW12345' },
        fromMe: true,
        from: '8801340517587@c.us',
        to: '8801783615366@c.us',
        body: '[নতুন ভয়েস অর্ডার]\n\nস্ক্রিপ্ট:\nহরিপুর ইউনিয়ন নির্বাচন সংক্রান্ত স্ক্রিপ্ট'
      };

      const res = await handleMessageCreate({
        msg: forwardMsg,
        client: { info: { wid: { user: '8801340517587' } } },
        db
      });

      assert.strictEqual(res.action, 'LINKED_MANUAL_VA2_FORWARD');
      const updatedOrder = getVoiceJobOrder(db, order.order_id);
      assert.strictEqual(updatedOrder.va2_forward_msg_id, 'true_8801783615366@c.us_FORW12345');
      db.close();
    });

    it('VA2 audio reply retries media download if first attempt fails with error r and succeeds on retry', async () => {
      const db = initDb(':memory:');
      const order = createVoiceJobOrder(db, {
        customerPhone: '8801605154774',
        customerName: 'Preenan',
        customerScriptMsgId: 'cust-script-retry',
        va2ForwardMsgId: 'script-forward-retry',
        scriptText: 'টেস্ট স্ক্রিপ্ট অডিও রিট্রাই',
        headline: 'অডিও রিট্রাই'
      });

      const sentMessages = [];
      const mockClient = {
        info: { wid: { user: '8801340517587' } },
        sendMessage: async (jid, content, options) => {
          sentMessages.push({ jid, content, options });
          return { id: { _serialized: 'ack-retry' } };
        }
      };

      let downloadAttempts = 0;
      const va2Msg = {
        id: { _serialized: 'va2-audio-retry-msg', id: 'va2-audio-retry-msg' },
        fromMe: false,
        from: '8801783615366@c.us',
        to: '8801340517587@c.us',
        hasMedia: true,
        type: 'document',
        filename: 'ভয়েস রিট্রাই ফাইনাল.mp3',
        mimetype: 'audio/mp3',
        hasQuotedMsg: true,
        quotedMsgId: 'script-forward-retry',
        _data: {
          quotedMsg: {
            body: `[নতুন ভয়েস অর্ডার #${order.order_id}]\n\nস্ক্রিপ্ট:\n${order.script_text}`
          }
        },
        downloadMedia: async () => {
          downloadAttempts++;
          if (downloadAttempts === 1) {
            throw new Error('r'); // Simulating the exact 'r' error from WhatsApp Web
          }
          return {
            data: Buffer.from('mock-audio').toString('base64'),
            mimetype: 'audio/mp3',
            filename: 'ভয়েস রিট্রাই ফাইনাল.mp3'
          };
        }
      };

      const res = await handleMessageCreate({
        msg: va2Msg,
        client: mockClient,
        db
      });

      assert.strictEqual(downloadAttempts, 2);
      assert.strictEqual(res.action, 'DELIVERED_VA2_AUDIO_DIRECT');
      assert.strictEqual(sentMessages.length, 1);
      assert.strictEqual(sentMessages[0].jid, '8801605154774@c.us');
      db.close();
    });

    it('VA2 audio reply returns VA2_AUDIO_DOWNLOAD_FAILED without running AirCheck or notifying VA2 if media download fails completely', async () => {
      const db = initDb(':memory:');
      const order = createVoiceJobOrder(db, {
        customerPhone: '8801605154774',
        customerName: 'Preenan',
        customerScriptMsgId: 'cust-script-fail',
        va2ForwardMsgId: 'script-forward-fail',
        scriptText: 'টেস্ট স্ক্রিপ্ট অডিও ফেইল',
        headline: 'অডিও ফেইল'
      });

      const sentMessages = [];
      const mockClient = {
        info: { wid: { user: '8801340517587' } },
        sendMessage: async (jid, content, options) => {
          sentMessages.push({ jid, content, options });
          return { id: { _serialized: 'ack-fail' } };
        }
      };

      let aircheckCalled = false;
      const mockCleanAudioFn = async () => {
        aircheckCalled = true;
        return { failed: true };
      };

      const va2Msg = {
        id: { _serialized: 'va2-audio-fail-msg', id: 'va2-audio-fail-msg' },
        fromMe: false,
        from: '8801783615366@c.us',
        to: '8801340517587@c.us',
        hasMedia: true,
        type: 'document',
        filename: 'recording.wav',
        mimetype: 'audio/wav',
        hasQuotedMsg: true,
        quotedMsgId: 'script-forward-fail',
        _data: {
          quotedMsg: {
            body: `[নতুন ভয়েস অর্ডার #${order.order_id}]\n\nস্ক্রিপ্ট:\n${order.script_text}`
          }
        },
        downloadMedia: async () => {
          throw new Error('r');
        }
      };

      const res = await handleMessageCreate({
        msg: va2Msg,
        client: mockClient,
        db,
        cleanVoiceoverAudioFn: mockCleanAudioFn
      });

      assert.strictEqual(res.action, 'VA2_AUDIO_DOWNLOAD_FAILED');
      assert.strictEqual(aircheckCalled, false, 'AirCheck should NOT be called on empty audio');
      // Should NOT notify VA2 with "এটা এডিট করে, স্ক্রিপ্টে রিপ্লাই দিয়ে পাঠান"
      const notifiedVa2ToEdit = sentMessages.some(m => m.content && m.content.includes('এটা এডিট করে'));
      assert.strictEqual(notifiedVa2ToEdit, false, 'Should not tell VA2 to edit manually when download failed');
      db.close();
    });

    it('VA2 audio reply with Bengali filename uses in-page pupPage fallback when msg.downloadMedia throws r and forwards directly to customer', async () => {
      const db = initDb(':memory:');
      const order = createVoiceJobOrder(db, {
        customerPhone: '8801918195071',
        customerName: 'Dengue News Client',
        customerScriptMsgId: 'cust-script-bengali-123',
        va2ForwardMsgId: 'va2-fwd-bengali-456',
        scriptText: 'ডেঙ্গু ও চিকুনগুনিয়া প্রতিরোধে কর্মসূচি অনুষ্ঠিত হয়েছে',
        headline: 'ডেঙ্গু প্রতিরোধ'
      });

      const sentMessages = [];
      let pupPageEvaluated = false;

      const mockClient = {
        info: { wid: { user: '8801340517587' } },
        pupPage: {
          evaluate: async (fn, args) => {
            pupPageEvaluated = true;
            return {
              data: Buffer.from('mock-bengali-audio-bytes').toString('base64'),
              mimetype: 'audio/mpeg',
              filename: 'শনিবার ক্লিনিং ডে.mp3'
            };
          }
        },
        sendMessage: async (jid, content, options) => {
          sentMessages.push({ jid, content, options });
          return { id: { _serialized: 'ack-bengali-forward-ok' } };
        }
      };

      const va2Msg = {
        id: { id: 'va2-stanza-bengali-789' }, // missing _serialized to test normalization
        fromMe: false,
        from: '8801783615366@c.us',
        to: '8801340517587@c.us',
        hasMedia: true,
        type: 'document',
        filename: 'শনিবার ক্লিনিং ডে.mp3',
        mimetype: 'audio/mpeg',
        hasQuotedMsg: true,
        quotedMsgId: 'va2-fwd-bengali-456',
        _data: {
          quotedMsg: {
            body: `[নতুন ভয়েস অর্ডার #${order.order_id}]\n\nস্ক্রিপ্ট:\n${order.script_text}`
          }
        },
        downloadMedia: async () => {
          throw new Error('Evaluation failed: r');
        }
      };

      const res = await handleMessageCreate({
        msg: va2Msg,
        client: mockClient,
        db
      });

      assert.strictEqual(pupPageEvaluated, true, 'pupPage.evaluate should be called when msg.downloadMedia throws r');
      assert.strictEqual(res.action, 'DELIVERED_VA2_AUDIO_DIRECT');
      assert.strictEqual(sentMessages.length, 1);
      assert.strictEqual(sentMessages[0].jid, '8801918195071@c.us');
      assert.strictEqual(sentMessages[0].options?.quotedMessageId, 'cust-script-bengali-123');
      assert.strictEqual(sentMessages[0].options?.sendMediaAsDocument, true);
      assert.strictEqual(sentMessages[0].content?.filename, 'শনিবার ক্লিনিং ডে.mp3');

      // Verify DB was updated
      const updatedOrder = db.prepare('SELECT * FROM voice_job_orders WHERE id = ?').get(order.id);
      assert.strictEqual(updatedOrder.status, 'DELIVERED');
      assert.strictEqual(updatedOrder.va2_audio_filename, 'শনিবার ক্লিনিং ডে.mp3');
      db.close();
    });

    it('recoverPendingWorkflows recovers pending order with null va2_forward_msg_id when offline audio reply is fetched', async () => {
      const db = initDb(':memory:');
      const order = createVoiceJobOrder(db, {
        customerPhone: '8801918195071',
        customerName: 'Dengue News Client',
        customerScriptMsgId: 'cust-script-dengue-789',
        va2ForwardMsgId: null, // null va2_forward_msg_id
        scriptText: 'ডেঙ্গু ও চিকুনগুনিয়া প্রতিরোধে প্রধানমন্ত্রী তারেক রহমানের নির্দেশনায়...',
        headline: 'ডেঙ্গু প্রতিরোধ'
      });

      const sentMessages = [];
      const offlineVa2AudioMsg = {
        id: { _serialized: 'offline-va2-msg-999', id: 'offline-va2-msg-999' },
        fromMe: false,
        from: '8801783615366@c.us',
        to: '8801340517587@c.us',
        hasMedia: true,
        type: 'document',
        filename: 'শনিবার ক্লিনিং ডে.mp3',
        mimetype: 'audio/mpeg',
        hasQuotedMsg: true,
        _data: {
          quotedStanzaId: 'some-previous-msg-id',
          quotedMsg: {
            body: `[নতুন ভয়েস অর্ডার #${order.order_id}]\nস্ক্রিপ্ট: ডেঙ্গু ও চিকুনগুনিয়া প্রতিরোধে প্রধানমন্ত্রী তারেক রহমানের নির্দেশনায়...`
          }
        },
        downloadMedia: async () => {
          return {
            data: Buffer.from('mock-offline-audio').toString('base64'),
            mimetype: 'audio/mpeg',
            filename: 'শনিবার ক্লিনিং ডে.mp3'
          };
        }
      };

      const mockClient = {
        info: { wid: { user: '8801340517587' } },
        getChatById: async (jid) => ({
          fetchMessages: async ({ limit }) => [offlineVa2AudioMsg]
        }),
        sendMessage: async (jid, content, options) => {
          sentMessages.push({ jid, content, options });
          return { id: { _serialized: 'ack-recovery-ok' } };
        }
      };

      const { recoverPendingWorkflows } = require('../src/bot');
      const recResult = await recoverPendingWorkflows({ client: mockClient, db });
      assert.strictEqual(recResult.recovered, 1);
      assert.strictEqual(sentMessages.length, 1);
      assert.strictEqual(sentMessages[0].jid, '8801918195071@c.us');
      assert.strictEqual(sentMessages[0].options?.sendMediaAsDocument, true);

      const updated = db.prepare('SELECT * FROM voice_job_orders WHERE id = ?').get(order.id);
      assert.strictEqual(updated.status, 'DELIVERED');
      db.close();
    });

    it('uses Gemini 2-word newsTitle for filename instead of outdated order.headline', async () => {
      const db = initDb(':memory:');
      const order = createVoiceJobOrder(db, {
        customerPhone: '8801755667788',
        customerName: 'Headline Test Customer',
        customerScriptMsgId: 'cust-script-msg-news-1',
        va2ForwardMsgId: 'va2-fwd-msg-news-2',
        scriptText: 'পুরোনো নিউজের টেক্সট যা আর প্রাসঙ্গিক নয়',
        headline: 'পুরোনো নিউজের লম্বা হেডলাইন যা ভুল'
      });

      const sentMessages = [];
      const mockClient = {
        info: { wid: { user: '8801340517587' } },
        sendMessage: async (jid, content, options) => {
          sentMessages.push({ jid, content, options });
          return { id: { _serialized: `sent-${Date.now()}` } };
        }
      };

      const wavBuffer = createWavBuffer(60);
      const va2Msg = {
        id: { _serialized: 'va2-audio-reply-title', id: 'va2-audio-reply-title' },
        fromMe: false,
        from: '8801783615366@c.us',
        to: '8801340517587@c.us',
        hasMedia: true,
        type: 'document',
        filename: 'Standard recording 999.wav',
        mimetype: 'audio/wav',
        hasQuotedMsg: true,
        getQuotedMessage: async () => ({
          id: { _serialized: 'va2-fwd-msg-news-2' },
          body: `[নতুন ভয়েস অর্ডার #${order.order_id}]\n\nস্ক্রিপ্ট:\n${order.script_text}`
        }),
        downloadMedia: async () => ({
          data: wavBuffer.toString('base64'),
          mimetype: 'audio/wav',
          filename: 'Standard recording 999.wav'
        })
      };

      const res = await handleMessageCreate({
        msg: va2Msg,
        client: mockClient,
        db,
        cleanVoiceoverAudioFn: async ({ audioBuffer }) => ({
          cleanBuffer: audioBuffer,
          durationSeconds: 59,
          cutsCount: 1,
          newsTitle: 'তিতাসে শতবর্ষী',
          modelUsed: 'gemini-3.8-flash',
          cuts: []
        })
      });

      assert.strictEqual(res.action, 'DELIVERED_VA2_AUDIO_AIRCHECK');
      assert.strictEqual(res.details.finalFilename, 'তিতাসে শতবর্ষী (59s).wav');
      assert.strictEqual(sentMessages[0].content.filename, 'তিতাসে শতবর্ষী (59s).wav');

      const updated = db.prepare('SELECT * FROM voice_job_orders WHERE order_id = ?').get(order.order_id);
      assert.strictEqual(updated.headline, 'তিতাসে শতবর্ষী');
      db.close();
    });

    it('when AirCheck fails, notifies VA2 quoting respective script message even if va2_forward_msg_id was initially null', async () => {
      const db = initDb(':memory:');
      const order = createVoiceJobOrder(db, {
        customerPhone: '8801755667788',
        customerName: 'Fail Test Customer',
        customerScriptMsgId: 'cust-script-msg-fail-1',
        va2ForwardMsgId: null,
        scriptText: 'স্ক্রিপ্ট টেস্ট'
      });

      const sentMessages = [];
      const mockClient = {
        info: { wid: { user: '8801340517587' } },
        sendMessage: async (jid, content, options) => {
          sentMessages.push({ jid, content, options });
          return { id: { _serialized: `sent-${Date.now()}` } };
        }
      };

      const wavBuffer = createWavBuffer(30);
      const va2Msg = {
        id: { _serialized: 'va2-audio-reply-fail-99', id: 'va2-audio-reply-fail-99' },
        fromMe: false,
        from: '8801783615366@c.us',
        to: '8801340517587@c.us',
        hasMedia: true,
        type: 'document',
        filename: 'recording.wav',
        mimetype: 'audio/wav',
        hasQuotedMsg: true,
        _data: {
          quotedStanzaId: 'quoted-script-stanza-123',
          quotedMsg: { body: `[নতুন ভয়েস অর্ডার #${order.order_id}]\nস্ক্রিপ্ট: স্ক্রিপ্ট টেস্ট` }
        },
        downloadMedia: async () => ({
          data: wavBuffer.toString('base64'),
          mimetype: 'audio/wav',
          filename: 'recording.wav'
        })
      };

      const res = await handleMessageCreate({
        msg: va2Msg,
        client: mockClient,
        db,
        cleanVoiceoverAudioFn: async () => ({
          failed: true,
          modelUsed: 'fallback',
          cutsCount: 0,
          cleanBuffer: wavBuffer
        })
      });

      assert.strictEqual(res.action, 'AIRCHECK_FAILED_NOTIFIED_VA2');
      assert.strictEqual(sentMessages.length, 1);
      assert.strictEqual(sentMessages[0].jid, '8801783615366@c.us');
      assert.strictEqual(sentMessages[0].content, 'এটা এডিট করে, স্ক্রিপ্টে রিপ্লাই দিয়ে পাঠান');
      assert.strictEqual(sentMessages[0].options.quotedMessageId, 'quoted-script-stanza-123');
      db.close();
    });

    it('VA2 audio reply matches order by explicit order ID in quoted message body even when quotedMsgId differs', async () => {
      const db = initDb(':memory:');
      // Create Order 1 (Preenan)
      const order1 = createVoiceJobOrder(db, {
        orderId: 'VJO-1111111111-1001',
        customerPhone: '8801605154774',
        customerName: 'Preenan',
        customerScriptMsgId: 'preenan-script-msg',
        va2ForwardMsgId: 'va2-preenan-fwd',
        scriptText: 'প্রথম খবরের স্ক্রিপ্ট',
        headline: 'প্রথম খবর'
      });
      // Create Order 2 (Riton Mia)
      const order2 = createVoiceJobOrder(db, {
        orderId: 'VJO-2222222222-2002',
        customerPhone: '8801748921188',
        customerName: 'Riton Mia',
        customerScriptMsgId: 'riton-script-msg',
        va2ForwardMsgId: 'va2-riton-fwd',
        scriptText: 'দ্বিতীয় খবরের স্ক্রিপ্ট',
        headline: 'দ্বিতীয় খবর'
      });

      const sentMessages = [];
      const mockClient = {
        info: { wid: { user: '8801340517587' } },
        sendMessage: async (jid, content, options) => {
          sentMessages.push({ jid, content, options });
          return { id: { _serialized: 'ack-riton-delivered' } };
        }
      };

      // VA2 replies to Riton Mia's order, but quotedStanzaId is arbitrary/corrupted or different
      const va2Msg = {
        id: { _serialized: 'va2-audio-reply-riton', id: 'va2-audio-reply-riton' },
        fromMe: false,
        from: '8801783615366@c.us',
        to: '8801340517587@c.us',
        hasMedia: true,
        type: 'document',
        filename: 'দ্বিতীয় খবর ফাইনাল.mp3',
        mimetype: 'audio/mp3',
        hasQuotedMsg: true,
        _data: {
          quotedStanzaId: 'unrecognized-stanza-id-999',
          quotedMsg: {
            body: '[নতুন ভয়েস অর্ডার #VJO-2222222222-2002]\n\nস্ক্রিপ্ট:\nকোনো অমিল স্ক্রিপ্ট টেক্সট'
          }
        },
        downloadMedia: async () => ({
          data: Buffer.from('mock-audio-bytes').toString('base64'),
          mimetype: 'audio/mp3',
          filename: 'দ্বিতীয় খবর ফাইনাল.mp3'
        })
      };

      const res = await handleMessageCreate({
        msg: va2Msg,
        client: mockClient,
        db
      });

      assert.strictEqual(res.action, 'DELIVERED_VA2_AUDIO_DIRECT');
      assert.strictEqual(res.details.orderId, 'VJO-2222222222-2002');
      assert.strictEqual(sentMessages[0].jid, '8801748921188@c.us');
      db.close();
    });

    it('VA2 audio reply refuses blind fallback when multiple pending orders exist and quoted message cannot be matched', async () => {
      const db = initDb(':memory:');
      // Create 2 pending orders
      createVoiceJobOrder(db, {
        orderId: 'VJO-1111111111-1001',
        customerPhone: '8801605154774',
        customerName: 'Preenan',
        customerScriptMsgId: 'preenan-msg',
        va2ForwardMsgId: 'preenan-fwd',
        scriptText: 'প্রথম খবরের স্ক্রিপ্ট',
        headline: 'প্রথম খবর'
      });
      createVoiceJobOrder(db, {
        orderId: 'VJO-2222222222-2002',
        customerPhone: '8801748921188',
        customerName: 'Riton Mia',
        customerScriptMsgId: 'riton-msg',
        va2ForwardMsgId: 'riton-fwd',
        scriptText: 'দ্বিতীয় খবরের স্ক্রিপ্ট',
        headline: 'দ্বিতীয় খবর'
      });

      const sentMessages = [];
      const mockClient = {
        info: { wid: { user: '8801340517587' } },
        sendMessage: async (jid, content, options) => {
          sentMessages.push({ jid, content, options });
          return { id: { _serialized: 'ack' } };
        }
      };

      // VA2 sends an audio reply quoting something without orderId, with non-matching body and unknown msgId
      const va2Msg = {
        id: { _serialized: 'va2-audio-reply-ambiguous', id: 'va2-audio-reply-ambiguous' },
        fromMe: false,
        from: '8801783615366@c.us',
        to: '8801340517587@c.us',
        hasMedia: true,
        type: 'document',
        filename: 'ambiguous.mp3',
        mimetype: 'audio/mp3',
        hasQuotedMsg: true,
        _data: {
          quotedStanzaId: 'unmatched-id',
          quotedMsg: {
            body: '[নতুন ভয়েস অর্ডার]\n\nঅজানা কোনো লেখা'
          }
        },
        downloadMedia: async () => ({
          data: Buffer.from('mock-audio-bytes').toString('base64'),
          mimetype: 'audio/mp3'
        })
      };

      const res = await handleMessageCreate({
        msg: va2Msg,
        client: mockClient,
        db
      });

      // Must NOT guess or deliver audio to either customer!
      assert.strictEqual(res.action, 'IGNORED_VA2_AUDIO_NO_ORDER');
      assert.strictEqual(sentMessages.length, 0);
      db.close();
    });

    it('outgoing forward message with [নতুন ভয়েস অর্ডার #VJO-...] links msgId to specific order and does NOT steal previous order when script unknown', async () => {
      const db = initDb(':memory:');
      const order1 = createVoiceJobOrder(db, {
        orderId: 'VJO-1111111111-1001',
        customerPhone: '8801605154774',
        customerName: 'Preenan',
        customerScriptMsgId: 'cust-script-1',
        va2ForwardMsgId: null,
        scriptText: 'পুরোনো স্ক্রিপ্ট',
        headline: 'পুরোনো খবর'
      });

      // Outgoing message with non-matching script and non-matching order ID
      const forwardMsg = {
        id: { _serialized: 'true_8801783615366@c.us_FORW99999', id: 'FORW99999' },
        fromMe: true,
        from: '8801340517587@c.us',
        to: '8801783615366@c.us',
        body: '[নতুন ভয়েস অর্ডার #VJO-9999999999-9999]\n\nস্ক্রিপ্ট:\nসম্পূর্ণ ভিন্ন একটি স্ক্রিপ্ট'
      };

      const res = await handleMessageCreate({
        msg: forwardMsg,
        client: { info: { wid: { user: '8801340517587' } } },
        db
      });

      // Because order VJO-9999999999-9999 doesn't exist, it should NOT link to Order 1!
      assert.strictEqual(res?.action, 'LINKED_MANUAL_VA2_FORWARD_NOT_FOUND');
      const order1After = getVoiceJobOrder(db, order1.order_id);
      assert.strictEqual(order1After.va2_forward_msg_id, null, 'Must NOT hijack Order 1!');
      db.close();
    });

    it('strictly ignores VA2 audio reply if quoted message does not contain Order ID even if quotedMsgId matches', async () => {
      const db = initDb(':memory:');
      const order = createVoiceJobOrder(db, {
        orderId: 'VJO-5555555555-5555',
        customerPhone: '8801712345678',
        customerName: 'Strict Order ID Client',
        customerScriptMsgId: 'cust-script-strict',
        va2ForwardMsgId: 'matching-va2-forward-id',
        scriptText: 'যে স্ক্রিপ্টে কোনো ভুল নেই',
        headline: 'টেস্ট খবর'
      });

      const sentMessages = [];
      const mockClient = {
        info: { wid: { user: '8801340517587' } },
        sendMessage: async (jid, content, options) => {
          sentMessages.push({ jid, content, options });
          return { id: { _serialized: 'ack' } };
        }
      };

      // VA2 sends audio quoting the forward message ID, but the quoted body does NOT have the VJO Order ID
      const va2Msg = {
        id: { _serialized: 'va2-audio-reply-no-orderid', id: 'va2-audio-reply-no-orderid' },
        fromMe: false,
        from: '8801783615366@c.us',
        to: '8801340517587@c.us',
        hasMedia: true,
        type: 'document',
        filename: 'টেস্ট খবর.mp3',
        mimetype: 'audio/mp3',
        hasQuotedMsg: true,
        quotedMsgId: 'matching-va2-forward-id',
        _data: {
          quotedStanzaId: 'matching-va2-forward-id',
          quotedMsg: {
            body: 'কেমন আছেন ভাই? কাজ শেষ হয়েছে।' // No VJO Order ID!
          }
        },
        downloadMedia: async () => ({
          data: Buffer.from('mock-audio-bytes').toString('base64'),
          mimetype: 'audio/mp3',
          filename: 'টেস্ট খবর.mp3'
        })
      };

      const res = await handleMessageCreate({
        msg: va2Msg,
        client: mockClient,
        db
      });

      // Must strictly be ignored because there was no Order ID in the quoted text!
      assert.strictEqual(res.action, 'IGNORED_VA2_AUDIO_NO_ORDER');
      assert.strictEqual(sentMessages.length, 0);
      db.close();
    });
  });
});


