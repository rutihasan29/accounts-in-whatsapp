const ngrok = require('@ngrok/ngrok');
const { setBotSetting } = require('./db');
const { PORT } = require('./config');

let activeListener = null;

async function startNgrokTunnel({ port = PORT || 3050, authtoken = null, domain = null, db = null } = {}) {
  const token = authtoken || process.env.NGROK_AUTHTOKEN;
  const customDomain = domain || process.env.NGROK_DOMAIN;

  if (!token) {
    console.warn('\n⚠️ [NGROK] Tunnel skipped: NGROK_AUTHTOKEN is not set in .env.');
    console.warn('   Get your free authtoken at: https://dashboard.ngrok.com/get-started/your-authtoken');
    console.warn('   Then add it to your .env file: NGROK_AUTHTOKEN=your_token_here\n');
    return { success: false, reason: 'MISSING_AUTHTOKEN' };
  }

  try {
    const forwardOptions = {
      addr: port,
      authtoken: token,
      request_header_add: ['ngrok-skip-browser-warning:true']
    };

    if (customDomain) {
      forwardOptions.domain = customDomain;
      forwardOptions.poolingEnabled = true;
    }

    try {
      activeListener = await ngrok.forward(forwardOptions);
    } catch (e) {
      if (e.message && e.message.includes('ERR_NGROK_334')) {
        console.warn('⚠️ [NGROK] Static domain collision (ERR_NGROK_334). Attempting dynamic endpoint...');
        try {
          delete forwardOptions.domain;
          delete forwardOptions.poolingEnabled;
          activeListener = await ngrok.forward(forwardOptions);
        } catch (dynamicErr) {
          console.warn('\n⚠️ [NGROK] Endpoint collision: Your static domain or ngrok session is currently active elsewhere.');
          console.warn('   Dashboard is fully online and accessible via:');
          console.warn(`   > Local:     http://localhost:${port}`);
          console.warn(`   > Tailscale: http://100.82.19.43:${port} (Mobile access)`);
          console.warn(`   > Wi-Fi:     http://192.168.0.101:${port} (Mobile access)\n`);
          return { success: false, reason: 'ENDPOINT_COLLISION', error: dynamicErr.message };
        }
      } else {
        throw e;
      }
    }
    const publicUrl = activeListener.url();

    console.log('\n====================================================');
    console.log('🚀 NGROK PUBLIC TUNNEL ESTABLISHED:');
    console.log(`   > Public URL:       ${publicUrl}`);
    console.log(`   > Mobile Dashboard: ${publicUrl}`);
    console.log(`   > Telecaller CRM:   ${publicUrl}/crm`);
    console.log('====================================================\n');

    if (db) {
      try {
        setBotSetting(db, 'public_url', publicUrl);
      } catch {}
    }

    return { success: true, url: publicUrl, listener: activeListener };
  } catch (err) {
    console.error('❌ [NGROK] Failed to establish tunnel:', err.message);
    return { success: false, error: err.message };
  }
}

async function stopNgrokTunnel() {
  if (activeListener) {
    try {
      await activeListener.close();
      console.log('🛑 [NGROK] Tunnel closed.');
    } catch {}
    activeListener = null;
  }
}

module.exports = {
  startNgrokTunnel,
  stopNgrokTunnel
};
