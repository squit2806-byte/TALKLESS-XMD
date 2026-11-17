const assert = require("assert");
const { EventEmitter } = require("events");
const fs = require("fs");
const path = require("path");
const { setupNewsletterAutoReaction } = require("./whatsapp");

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const testSessions = [];

(async () => {
  const jid = "120363426406372312@newsletter";
  const makeSocket = () => {
    const ev = new EventEmitter();
    const reactions = [];
    const sock = { ev, reactions, newsletterReactMessage: async (...args) => reactions.push(args) };
    const phone = `test-${process.pid}-${Math.random().toString(16).slice(2)}`;
    const dir = path.join("database", "sessions", phone);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "channelAutoReact.json"), JSON.stringify({ enabled: true }));
    testSessions.push(dir);
    sock.pollChannelHistory = setupNewsletterAutoReaction(sock, phone);
    return sock;
  };

  // Each paired socket has its own listener, even when the account has not followed the channel.
  const first = makeSocket();
  const second = makeSocket();
  const message = { key: { remoteJid: jid, server_id: "post-1", fromMe: false } };
  first.ev.emit("messages.upsert", { messages: [message], type: "notify" });
  second.ev.emit("messages.upsert", { messages: [message], type: "notify" });
  await delay(20);
  assert.equal(first.reactions.length, 1);
  assert.equal(second.reactions.length, 1);
  assert.deepEqual(first.reactions[0].slice(0, 2), [jid, "post-1"]);
  assert.deepEqual(second.reactions[0].slice(0, 2), [jid, "post-1"]);
  assert.notEqual(second.reactions[0][2], undefined);

  // History polling supplies a fallback even when no messages.upsert follow/event arrives.
  const polled = makeSocket();
  polled.generateMessageTag = () => "poll-tag";
  polled.query = async () => ({
    tag: "iq",
    content: [{ tag: "messages", content: [{ tag: "message", attrs: { server_id: "history-post" } }] }]
  });
  await polled.pollChannelHistory();
  assert.equal(polled.reactions.length, 1);
  assert.deepEqual(polled.reactions[0].slice(0, 2), [jid, "history-post"]);

  // Duplicate delivery is suppressed and the bot does not react to its own post.
  first.ev.emit("messages.upsert", { messages: [message, { key: { ...message.key, server_id: "own-post", fromMe: true } }] });
  await delay(20);
  assert.equal(first.reactions.length, 1);

  // A transient failure is retried, and a later duplicate event remains deduplicated.
  const retry = makeSocket();
  let attempts = 0;
  retry.newsletterReactMessage = async (...args) => {
    attempts++;
    if (attempts === 1) throw new Error("temporary network failure");
    retry.reactions.push(args);
  };
  retry.ev.emit("messages.upsert", { messages: [{ key: { remoteJid: jid, id: "fallback-post", fromMe: false } }] });
  await delay(1200);
  assert.equal(attempts, 2);
  assert.equal(retry.reactions.length, 1);
  retry.ev.emit("messages.upsert", { messages: [{ key: { remoteJid: jid, id: "fallback-post", fromMe: false } }] });
  await delay(20);
  assert.equal(attempts, 2);
  console.log("channel auto-reaction behavior: all passed");
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
}).finally(() => {
  for (const dir of testSessions) fs.rmSync(dir, { recursive: true, force: true });
});
