const singleton = require("./Singleton");

const KAD_HEADER_SIZE = 4;
const PEER_ENTRY_SIZE = 8;
const ORIGIN_INFO_SIZE = 6;
const SEARCH_META_SIZE = 4;

module.exports = {
  makeKadPacket: function (type, senderName, dht, extraData = {}) {
    const knownPeers = dht.filter((peer) => peer !== null);
    const nameBuf = Buffer.from(senderName);
    const header = Buffer.alloc(KAD_HEADER_SIZE);

    storeBitPacket(header, 11, 0, 4);
    storeBitPacket(header, type, 4, 5);
    storeBitPacket(header, knownPeers.length, 9, 11);
    storeBitPacket(header, nameBuf.length, 20, 12);

    const peerBuf = buildPeerBuffer(knownPeers);
    if (type !== 4) {
      return Buffer.concat([header, peerBuf, nameBuf]);
    }

    const originInfo = Buffer.alloc(ORIGIN_INFO_SIZE);
    const originIPParts = extraData.originIP.split(".").map(Number);
    for (let i = 0; i < 4; i++) {
      originInfo[i] = originIPParts[i];
    }
    originInfo.writeUInt16BE(extraData.originPort, 4);

    const imageNameBuf = Buffer.from(extraData.imgName);
    const searchMeta = Buffer.alloc(SEARCH_META_SIZE);
    storeBitPacket(searchMeta, extraData.imgType, 0, 4);
    storeBitPacket(searchMeta, imageNameBuf.length, 4, 28);

    return Buffer.concat([header, peerBuf, nameBuf, originInfo, searchMeta, imageNameBuf]);
  },

  handleWelcomePacket: function (data) {
    const numPeers = parseBitPacket(data, 9, 11);
    return parsePeerBuffer(data, numPeers);
  },

  getSenderName: function (data) {
    const numPeers = parseBitPacket(data, 9, 11);
    const nameLen = parseBitPacket(data, 20, 12);
    const nameOffset = KAD_HEADER_SIZE + (numPeers * PEER_ENTRY_SIZE);
    return data.slice(nameOffset, nameOffset + nameLen).toString();
  },

  parseSearchPacket: function (data) {
    const numPeers = parseBitPacket(data, 9, 11);
    const peers = parsePeerBuffer(data, numPeers);
    const senderName = this.getSenderName(data);
    const nameLen = parseBitPacket(data, 20, 12);
    let offset = KAD_HEADER_SIZE + (numPeers * PEER_ENTRY_SIZE) + nameLen;

    const originIP = `${data[offset]}.${data[offset + 1]}.${data[offset + 2]}.${data[offset + 3]}`;
    const originPort = data.readUInt16BE(offset + 4);
    offset += ORIGIN_INFO_SIZE;

    const imgType = parseBitPacket(data, offset * 8, 4);
    const imgNameLen = parseBitPacket(data, (offset * 8) + 4, 28);
    offset += SEARCH_META_SIZE;

    const imgName = data.slice(offset, offset + imgNameLen).toString();
    return {
      senderName,
      peers,
      originIP,
      originPort,
      imgType,
      imgName,
    };
  },

  parseBitPacket: (packet, offset, length) => parseBitPacket(packet, offset, length),
};

function buildPeerBuffer(peers) {
  const peerBuf = Buffer.alloc(peers.length * PEER_ENTRY_SIZE);
  peers.forEach((peer, index) => {
    const ipParts = peer.ip.split(".").map(Number);
    const offset = index * PEER_ENTRY_SIZE;
    for (let i = 0; i < 4; i++) {
      peerBuf[offset + i] = ipParts[i];
    }
    peerBuf.writeUInt16BE(peer.port, offset + 4);
  });
  return peerBuf;
}

function parsePeerBuffer(data, numPeers) {
  const peerList = [];
  for (let i = 0; i < numPeers; i++) {
    const offset = KAD_HEADER_SIZE + (i * PEER_ENTRY_SIZE);
    const ip = `${data[offset]}.${data[offset + 1]}.${data[offset + 2]}.${data[offset + 3]}`;
    const port = data.readUInt16BE(offset + 4);
    peerList.push({ ip, port, id: singleton.getPeerID(ip, port) });
  }
  return peerList;
}

function parseBitPacket(packet, offset, length) {
  let number = 0;
  for (var i = 0; i < length; i++) {
    let bytePosition = Math.floor((offset + i) / 8);
    let bitPosition = 7 - ((offset + i) % 8);
    let bit = (packet[bytePosition] >> bitPosition) & 1;
    number = (number << 1) | bit;
  }
  return number;
}

function storeBitPacket(packet, value, offset, length) {
  let lastBitPosition = offset + length - 1;
  let number = BigInt(value).toString(2);
  let j = number.length - 1;
  for (var i = 0; i < number.length; i++) {
    let bytePosition = Math.floor(lastBitPosition / 8);
    let bitPosition = 7 - (lastBitPosition % 8);
    if (j >= 0 && number.charAt(j--) == "1") {
      packet[bytePosition] |= 1 << bitPosition;
    }
    lastBitPosition--;
  }
}