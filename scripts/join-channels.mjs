import { WebClient } from '@slack/web-api';
import { readFileSync } from 'fs';

const envText = readFileSync('/Users/callmejoh/nanoclaw/.env', 'utf8');
const env = Object.fromEntries(
  envText.split('\n')
    .filter(l => l && !l.startsWith('#') && l.includes('='))
    .map(l => { const i = l.indexOf('='); return [l.slice(0, i), l.slice(i + 1)]; })
);

// Use captor bot (already in all channels) to invite yeoungju bot
const captorClient = new WebClient(env.DIGEST_BOT_TOKEN);
const YEOUNGJU_BOT_USER_ID = 'U0AFD03C8UW';

const channels = [
  'C04J32197PX', 'C0A999N285P', 'C0A900USV7E', 'C0A8UBVPSMU',
  'C0A901G5QFN', 'C08P9B7UMCH', 'C07JJ9Q9Q1J', 'C06DUEZEC95',
  'C02SA03FA14', 'C050BAH8963', 'C059HJTCKCM',
];

for (const channel of channels) {
  try {
    await captorClient.conversations.invite({ channel, users: YEOUNGJU_BOT_USER_ID });
    console.log('✅ invited:', channel);
  } catch (e) {
    const err = e.data?.error || e.message;
    if (err === 'already_in_channel') {
      console.log('✓ already in:', channel);
    } else {
      console.log('❌ failed:', channel, err);
    }
  }
}
