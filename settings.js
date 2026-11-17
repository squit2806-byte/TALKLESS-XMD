require("dotenv").config({ quiet: true });

module.exports = {
  botName: "TALKLESS XMD",
  owner: "@Clavins - 𝐓𝐀𝐋𝐊 𝐋𝐄𝐒𝐒 ⃝⃪",
  telegramToken: process.env.TELEGRAM_BOT_TOKEN || "",
  telegramOwner: 8703390483,
  whatsappOwner: "254781447360@s.whatsapp.net",

  // Constant pairing code requested from WhatsApp instead of a random one.
  // Exactly eight alphanumerics, as WhatsApp requires.
  pairingCode: "TALKLESS",

  prefix: /^[°•π÷×¶∆£¢€¥®™+✓_=|~!?@#$%^&.©^]/i,

  sessionPath: "./database/sessions/",

  // Neon pairing website (Vercel). The bot polls this database for pairing
  // requests and writes the generated codes back, exactly like TALKLESS ULTRA.
  neonDatabaseUrl: process.env.NEON_DATABASE_URL || "",
  websiteUrl: process.env.WEBSITE_URL || "https://talkless-pairing.vercel.app",

  connectionImage: "./media/talkless-xmd-brand.jpg",

  theme: {
    name: "TALKLESS XMD",
    mode: "DARK",
    primaryColor: "#007BFF",
    secondaryColor: "#FFFFFF",
    backgroundColor: "#000000",
    accentColor: "#00A2FF"
  },

  fonts: {
    bold: (text) => {
      const chars = {
        'a': '𝗮', 'b': '𝗯', 'c': '𝗰', 'd': '𝗱', 'e': '𝗲', 'f': '𝗳',
        'g': '𝗴', 'h': '𝗵', 'i': '𝗶', 'j': '𝗷', 'k': '𝗸', 'l': '𝗹',
        'm': '𝗺', 'n': '𝗻', 'o': '𝗼', 'p': '𝗽', 'q': '𝗾', 'r': '𝗿',
        's': '𝘀', 't': '𝘁', 'u': '𝘂', 'v': '𝘃', 'w': '𝘄', 'x': '𝘅',
        'y': '𝘆', 'z': '𝘇',
        'A': '𝗔', 'B': '𝗕', 'C': '𝗖', 'D': '𝗗', 'E': '𝗘', 'F': '𝗙',
        'G': '𝗚', 'H': '𝗛', 'I': '𝗜', 'J': '𝗝', 'K': '𝗞', 'L': '𝗟',
        'M': '𝗠', 'N': '𝗡', 'O': '𝗢', 'P': '𝗣', 'Q': '𝗤', 'R': '𝗥',
        'S': '𝗦', 'T': '𝗧', 'U': '𝗨', 'V': '𝗩', 'W': '𝗪', 'X': '𝗫',
        'Y': '𝗬', 'Z': '𝗭',
        '0': '𝟬', '1': '𝟭', '2': '𝟮', '3': '𝟯', '4': '𝟰',
        '5': '𝟱', '6': '𝟲', '7': '𝟳', '8': '𝟴', '9': '𝟵'
      };
      return text.split('').map(char => chars[char] || char).join('');
    },

    italic: (text) => {
      const chars = {
        'a': '𝘢', 'b': '𝘣', 'c': '𝘤', 'd': '𝘥', 'e': '𝘦', 'f': '𝘧',
        'g': '𝘨', 'h': '𝘩', 'i': '𝘪', 'j': '𝘫', 'k': '𝘬', 'l': '𝘭',
        'm': '𝘮', 'n': '𝘯', 'o': '𝘰', 'p': '𝘱', 'q': '𝘲', 'r': '𝘳',
        's': '𝘴', 't': '𝘵', 'u': '𝘶', 'v': '𝘷', 'w': '𝘸', 'x': '𝘹',
        'y': '𝘺', 'z': '𝘻',
        'A': '𝘈', 'B': '𝘉', 'C': '𝘊', 'D': '𝘋', 'E': '𝘌', 'F': '𝘍',
        'G': '𝘎', 'H': '𝘏', 'I': '𝘐', 'J': '𝘑', 'K': '𝘒', 'L': '𝘓',
        'M': '𝘔', 'N': '𝘕', 'O': '𝘖', 'P': '𝘗', 'Q': '𝘘', 'R': '𝘙',
        'S': '𝘚', 'T': '𝘛', 'U': '𝘜', 'V': '𝘝', 'W': '𝘞', 'X': '𝘟',
        'Y': '𝘠', 'Z': '𝘡'
      };
      return text.split('').map(char => chars[char] || char).join('');
    }
  }
};
