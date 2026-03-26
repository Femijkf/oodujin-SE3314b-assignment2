// Fixed header size for the Task 2 image response packet format.
const HEADER_SIZE = 12;

module.exports = {
  HEADER_SIZE,

  // Builds a complete Task 2 image response packet from header fields and payload bytes.
  getPacket: function (resType, sequenceNumber, isLast, payload) {
    const mediaData = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
    const header = Buffer.alloc(HEADER_SIZE);

    storeBitPacket(header, 11, 0, 4);
    storeBitPacket(header, resType, 4, 5);
    storeBitPacket(header, sequenceNumber, 9, 23);
    storeBitPacket(header, isLast ? 1 : 0, 32, 1);
    storeBitPacket(header, mediaData.length, 33, 31);

    return Buffer.concat([header, mediaData]);
  },

  // Parses a received Task 2 image response packet into readable fields.
  parsePacket: function (packet) {
    const payloadSize = parseBitPacket(packet, 33, 31);
    return {
      version: parseBitPacket(packet, 0, 4),
      responseType: parseBitPacket(packet, 4, 5),
      sequenceNumber: parseBitPacket(packet, 9, 23),
      isLast: parseBitPacket(packet, 32, 1) === 1,
      payloadSize,
      payload: packet.slice(HEADER_SIZE, HEADER_SIZE + payloadSize),
    };
  },
};

// Reads a numeric value from a specific bit range inside a packet buffer.
function parseBitPacket(packet, offset, length) {
  let number = 0;
  for (let i = 0; i < length; i++) {
    const bytePosition = Math.floor((offset + i) / 8);
    const bitPosition = 7 - ((offset + i) % 8);
    const bit = (packet[bytePosition] >> bitPosition) & 1;
    number = (number << 1) | bit;
  }
  return number;
}

// Stores a numeric value into a specific bit range inside a packet buffer.
function storeBitPacket(packet, value, offset, length) {
  let lastBitPosition = offset + length - 1;
  let number = BigInt(value).toString(2);
  let j = number.length - 1;
  for (let i = 0; i < number.length; i++) {
    let bytePosition = Math.floor(lastBitPosition / 8);
    let bitPosition = 7 - (lastBitPosition % 8);
    if (number.charAt(j--) == "1") {
      packet[bytePosition] |= 1 << bitPosition;
    }
    lastBitPosition--;
  }
}
