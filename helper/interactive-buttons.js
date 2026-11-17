const {
  generateWAMessageFromContent,
  prepareWAMessageMedia,
  proto
} = require("@whiskeysockets/baileys");

function normalizeButtons(buttons = []) {
  if (!Array.isArray(buttons) || buttons.length < 1 || buttons.length > 3) {
    throw new Error("Interactive messages need between 1 and 3 buttons.");
  }
  return buttons.map((button, index) => {
    if (button.name === "cta_url") {
      if (!button.url || !/^https:\/\//i.test(button.url)) throw new Error("URL buttons require an HTTPS URL.");
      return {
        name: "cta_url",
        buttonParamsJson: JSON.stringify({ display_text: button.text || `Open link ${index + 1}`, url: button.url })
      };
    }
    if (!button.id || !button.text) throw new Error("Quick-reply buttons need both an id and display text.");
    return {
      name: "quick_reply",
      buttonParamsJson: JSON.stringify({ display_text: String(button.text).slice(0, 25), id: String(button.id) })
    };
  });
}

function buildInteractiveMessage({ text, footer, title, buttons, imageMessage } = {}) {
  if (!String(text || "").trim()) throw new Error("Interactive message text is required.");
  const header = imageMessage || title
    ? proto.Message.InteractiveMessage.Header.create({
        ...(title ? { title: String(title).slice(0, 60) } : {}),
        ...(imageMessage ? { imageMessage, hasMediaAttachment: true } : {})
      })
    : undefined;
  const interactiveMessage = proto.Message.InteractiveMessage.create({
    ...(header ? { header } : {}),
    body: proto.Message.InteractiveMessage.Body.create({ text: String(text) }),
    ...(footer ? { footer: proto.Message.InteractiveMessage.Footer.create({ text: String(footer) }) } : {}),
    nativeFlowMessage: proto.Message.InteractiveMessage.NativeFlowMessage.create({
      buttons: normalizeButtons(buttons),
      messageVersion: 1
    })
  });
  return {
    messageContextInfo: { deviceListMetadata: {}, deviceListMetadataVersion: 2 },
    interactiveMessage
  };
}

async function sendInteractiveMessage(sock, jid, options = {}) {
  if (!sock?.relayMessage || !sock?.user?.id) throw new Error("A connected Baileys socket is required to send buttons.");
  let imageMessage;
  if (options.image) {
    const media = await prepareWAMessageMedia({ image: options.image }, {
      upload: sock.waUploadToServer,
      logger: sock.logger
    });
    imageMessage = media.imageMessage;
  }
  const message = buildInteractiveMessage({ ...options, imageMessage });
  const generated = generateWAMessageFromContent(jid, message, {
    userJid: sock.user.id,
    quoted: options.quoted
  });
  const isGroup = jid.endsWith("@g.us");
  const additionalNodes = [{
    tag: "biz",
    attrs: {},
    content: [{
      tag: "interactive",
      attrs: { type: "native_flow", v: "1" },
      content: [{ tag: "native_flow", attrs: { v: "9", name: "mixed" } }]
    }]
  }];
  if (!isGroup) additionalNodes.push({ tag: "bot", attrs: { biz_bot: "1" } });
  await sock.relayMessage(jid, generated.message, {
    messageId: generated.key.id,
    additionalNodes
  });
  return generated;
}

module.exports = { buildInteractiveMessage, normalizeButtons, sendInteractiveMessage };
