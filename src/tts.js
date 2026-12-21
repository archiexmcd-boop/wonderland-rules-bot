const { AttachmentBuilder, SlashCommandBuilder } = require('discord.js');
const { MsEdgeTTS, OUTPUT_FORMAT } = require('msedge-tts');

const MAX_CHARS = 1000;
const VOICES = {
  'Brian (US male, most natural)': 'en-US-BrianMultilingualNeural', 'Christopher (US male)': 'en-US-ChristopherNeural',
  'Ava (US female, natural)': 'en-US-AvaMultilingualNeural', 'Emma (US female, natural)': 'en-US-EmmaMultilingualNeural',
  'Guy (US male)': 'en-US-GuyNeural', 'Ryan (UK male)': 'en-GB-RyanNeural', 'Sonia (UK female)': 'en-GB-SoniaNeural',
};

const commands = [
  new SlashCommandBuilder().setName('tts').setDescription('Turn your message into an AI-voiced audio file')
    .setDMPermission(false)
    .addStringOption((o) => o.setName('message').setDescription('What the AI voice should say').setRequired(true).setMaxLength(MAX_CHARS))
    .addStringOption((o) => o.setName('voice').setDescription('Voice (default Brian)')
      .addChoices(...Object.entries(VOICES).map(([name, value]) => ({ name, value })))),
];

async function synthesize(text, voice) {
  const tts = new MsEdgeTTS();
  await tts.setMetadata(voice, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3);
  const { audioStream } = tts.toStream(text);
  const chunks = [];
  const read = (async () => { for await (const c of audioStream) chunks.push(c); })();
  await Promise.race([read, new Promise((_, rej) => setTimeout(() => rej(new Error('TTS timeout')), 60000))]);
  const buf = Buffer.concat(chunks);
  if (!buf.length) throw new Error('empty audio');
  return buf;
}

async function handleCommand(i) {
  await i.deferReply();
  const text = i.options.getString('message', true);
  const voice = i.options.getString('voice') || 'en-US-BrianMultilingualNeural';
  try {
    const audio = await synthesize(text, voice);
    return i.editReply({ files: [new AttachmentBuilder(audio, { name: 'tts.mp3' })], allowedMentions: { parse: [] } });
  } catch (e) {
    console.error('[tts]', e);
    return i.editReply('Could not generate the audio. Please try again later.');
  }
}

module.exports = { commands, handleCommand };
