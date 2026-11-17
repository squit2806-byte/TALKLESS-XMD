const crypto = require('crypto');

const generateSessionId = () => {
  return crypto.randomBytes(16).toString('hex');
};

const generateDeviceId = () => {
  return crypto.randomBytes(8).toString('hex').toUpperCase();
};

// WhatsApp pairing codes are always eight alphanumeric characters.
// WhatsApp pairing codes are upper-case; display them exactly that way.
const formatPairingCode = (code) => {
  const normalized = String(code || "").replace(/[^a-zA-Z0-9]/g, "").toUpperCase();
  if (!/^[A-Z0-9]{8}$/.test(normalized)) return null;
  return normalized;
};

const validatePhoneNumber = (number) => {
  number = number.replace(/[^0-9]/g, '');
  if (number.length < 10 || number.length > 15) {
    return null;
  }
  return number;
};

const generateRandomString = (length = 16) => {
  return crypto.randomBytes(length).toString('hex');
};

module.exports = {
  generateSessionId,
  generateDeviceId,
  formatPairingCode,
  validatePhoneNumber,
  generateRandomString
};
