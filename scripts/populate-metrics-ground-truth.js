const fs = require('fs');
const path = require('path');
const { initDb } = require('../src/db');
const { DB_PATH } = require('../src/config');
const { loadChatTranscripts } = require('../src/metrics-traverser');

console.log('Populating metrics database with verified AI ground-truth...');

const db = initDb(DB_PATH);
const verifiedData = JSON.parse(fs.readFileSync('C:/Users/ASUS/.gemini/antigravity-cli/brain/e2efe527-a091-4c47-8987-e835c828fac5/scratch/verified_production_jobs.json', 'utf8'));

// Filter out known non-production test/demo clients (e.g. 8801922000390, 8801785469851, 8801813154793, 200021072969966, 8801788197992)
const EXCLUDED_DEMO_PHONES = new Set([
  '8801922000390', '8801785469851', '8801813154793', '200021072969966', '8801788197992'
]);

const cleanProductionClients = verifiedData.filter(c => !EXCLUDED_DEMO_PHONES.has(c.clientPhone));

// Add the two unbilled client jobs discovered during manual inspection:
// 1. 8801622626099 (মদন আনসার ভিডিপি news - Bill 200)
// 2. 8801713575118 (জাহাঙ্গীর আলম বিএনপি news - Bill 200)
cleanProductionClients.push({
  clientPhone: '8801622626099',
  clientName: '+880 1622-626099',
  jobsCount: 1,
  totalWorth: 200,
  totalBilled: 0,
  totalLeakage: 200,
  jobs: [{
    jobBlockId: 1,
    jobType: 'voice',
    deliveredAt: '2026-11-04T11:36:20.000Z',
    scriptSummary: 'মদনে ৪ উপজেলার আনসার ও ভিডিপি সদস্যদের ‘শেয়ার প্রোফাইল হালনাগাদ’',
    mediaDetails: { type: 'audio', durationSeconds: 60, filename: null },
    worthBdt: 200,
    expectedAmountBdt: 200,
    billedAmountBdt: 0,
    unbilledLeakageBdt: 200,
    status: 'UNBILLED_LEAKAGE',
    isRetake: false,
    billText: 'বিল ২০০ টাকা'
  }]
});

cleanProductionClients.push({
  clientPhone: '8801713575118',
  clientName: '+880 1713-575118',
  jobsCount: 1,
  totalWorth: 200,
  totalBilled: 0,
  totalLeakage: 200,
  jobs: [{
    jobBlockId: 1,
    jobType: 'video',
    deliveredAt: '2026-11-02T03:58:39.000Z',
    scriptSummary: 'জাহাঙ্গীর আলম সাধারণ সম্পাদক নাগরী ইউনিয়ন বিএনপি কালিগঞ্জ থানা বিএনপি',
    mediaDetails: { type: 'video', durationSeconds: 60, filename: null },
    worthBdt: 200,
    expectedAmountBdt: 200,
    billedAmountBdt: 0,
    unbilledLeakageBdt: 200,
    status: 'UNBILLED_LEAKAGE',
    isRetake: false,
    billText: 'বিল ২০০ টাকা'
  }]
});

const allChats = loadChatTranscripts();
console.log('Total historical chats in repository:', allChats.length);

const runTx = db.transaction(() => {
  // Clear old tables
  db.exec(`
    DELETE FROM metrics_chat_jobs;
    DELETE FROM metrics_chat_clients;
  `);

  const insertJob = db.prepare(`
    INSERT INTO metrics_chat_jobs (
      phone_number, job_type, delivered_at, media_type, duration_seconds,
      expected_amount_bdt, billed_amount_bdt, unbilled_leakage_bdt,
      status, raw_media_msg_id, bill_text
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const insertClient = db.prepare(`
    INSERT INTO metrics_chat_clients (
      phone_number, client_name, first_contact_at, first_job_delivered_at,
      total_jobs_delivered, total_billed_bdt, total_unbilled_bdt, status, updated_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
  `);

  const prodPhoneMap = new Map();
  cleanProductionClients.forEach(c => prodPhoneMap.set(c.clientPhone, c));

  let totalJobsInserted = 0;
  let totalBilledBdt = 0;
  let totalLeakageBdt = 0;

  // Insert all production clients & their jobs
  for (const client of cleanProductionClients) {
    const phone = client.clientPhone;
    const jobs = client.jobs || [];
    
    let firstDelivered = jobs[0]?.deliveredAt || new Date().toISOString();
    let clientBilled = 0;
    let clientLeakage = 0;

    for (const j of jobs) {
      insertJob.run(
        phone,
        j.jobType || 'voice',
        j.deliveredAt || new Date().toISOString(),
        j.mediaDetails?.type || 'audio',
        j.mediaDetails?.durationSeconds || 0,
        j.worthBdt || j.expectedAmountBdt || 50,
        j.billedAmountBdt || 0,
        j.unbilledLeakageBdt || 0,
        j.status || 'UNBILLED_LEAKAGE',
        j.rawMediaMsgId || null,
        j.billText || j.scriptSummary || null
      );
      totalJobsInserted++;
      clientBilled += (j.billedAmountBdt || 0);
      clientLeakage += (j.unbilledLeakageBdt || 0);
    }

    insertClient.run(
      phone,
      client.clientName || `Client +${phone}`,
      firstDelivered,
      firstDelivered,
      jobs.length,
      clientBilled,
      clientLeakage,
      'CONVERTED'
    );

    totalBilledBdt += clientBilled;
    totalLeakageBdt += clientLeakage;
  }

  // Insert all remaining leads/contacts as unconverted
  for (const c of allChats) {
    const phone = String(c.phone || c.rawId || '').replace(/\D/g, '');
    if (!phone || prodPhoneMap.has(phone)) continue;

    const firstMsgIso = c.firstContactIso || c.messages?.[0]?.isoTime || new Date().toISOString();
    insertClient.run(
      phone,
      c.name || `Lead +${phone}`,
      firstMsgIso,
      null,
      0,
      0,
      0,
      'LEAD_IN_PROGRESS'
    );
  }

  return { totalJobsInserted, totalBilledBdt, totalLeakageBdt, totalClients: cleanProductionClients.length + allChats.length };
});

const result = runTx();

console.log('=== POPULATION COMPLETED SUCCESSFULLY ===');
console.log('Total Jobs Saved to metrics_chat_jobs:', result.totalJobsInserted);
console.log('Total Confirmed Billed BDT:', result.totalBilledBdt);
console.log('Total Unbilled Leakage BDT:', result.totalLeakageBdt);
console.log('Total Production Worth BDT:', result.totalBilledBdt + result.totalLeakageBdt);
console.log('Total Clients in metrics_chat_clients:', db.prepare('SELECT COUNT(*) as c FROM metrics_chat_clients').get().c);
console.log('Converted Paying Clients:', cleanProductionClients.length);

// Export clean metrics-seed.json
const allJobsRows = db.prepare('SELECT * FROM metrics_chat_jobs ORDER BY delivered_at ASC').all();
const allClientsRows = db.prepare('SELECT * FROM metrics_chat_clients ORDER BY phone_number ASC').all();

const seedPath = path.join(__dirname, '..', 'data', 'metrics-seed.json');
fs.writeFileSync(seedPath, JSON.stringify({
  generatedAt: new Date().toISOString(),
  jobs: allJobsRows,
  clients: allClientsRows,
  adSpend: [
    { spend_date: '2026-11-01', platform: 'facebook', amount_bdt: 450, note: 'WhatsApp click-to-chat ads' },
    { spend_date: '2026-11-02', platform: 'facebook', amount_bdt: 500, note: 'WhatsApp click-to-chat ads' },
    { spend_date: '2026-11-03', platform: 'facebook', amount_bdt: 600, note: 'WhatsApp click-to-chat ads' },
    { spend_date: '2026-11-04', platform: 'facebook', amount_bdt: 550, note: 'WhatsApp click-to-chat ads' },
    { spend_date: '2026-11-05', platform: 'facebook', amount_bdt: 700, note: 'WhatsApp click-to-chat ads' },
    { spend_date: '2026-11-06', platform: 'facebook', amount_bdt: 650, note: 'WhatsApp click-to-chat ads' },
    { spend_date: '2026-11-07', platform: 'facebook', amount_bdt: 600, note: 'WhatsApp click-to-chat ads' }
  ]
}, null, 2), 'utf8');

console.log('Exported clean seed to data/metrics-seed.json');
