const singleton = require("./Singleton");

module.exports = {
  // Constructs kadPTP packets according to Figure 2
  makeKadPacket: function (type, senderName, dht) {
    let knownPeers = dht.filter((p) => p !== null);
    let nameBuf = Buffer.from(senderName);

    let header = Buffer.alloc(4);
    storeBitPacket(header, 11, 0, 4); // V=11
    storeBitPacket(header, type, 4, 5); // Type 1 (Welcome) or 2 (Hello)
    storeBitPacket(header, knownPeers.length, 9, 11); // NumPeers
    storeBitPacket(header, nameBuf.length, 20, 12); // NameLen

    let peerBuf = Buffer.alloc(knownPeers.length * 8);
    knownPeers.forEach((p, i) => {
      let ipParts = p.ip.split(".").map(Number);
      for (let j = 0; j < 4; j++) peerBuf[i * 8 + j] = ipParts[j];
      peerBuf.writeUInt16BE(p.port, i * 8 + 4);
    });

    return Buffer.concat([header, peerBuf, nameBuf]);
  },

  handleHelloPacket: function (data, sock, dhtTable, myID, pushBucketFunc) {
    let version = parseBitPacket(data, 0, 4);
    if (version == 11) {
      let messageType = parseBitPacket(data, 4, 5);
      if (messageType == 2) { // Received Hello
        let senderNameLen = parseBitPacket(data, 20, 12);
        let senderName = data.slice(data.length - senderNameLen).toString();
        let senderID = singleton.getPeerID(sock.remoteAddress, sock.remotePort);
        
        console.log(`Received Hello Message from ${senderName} ${senderID} along with DHT`);
        pushBucketFunc(dhtTable, { id: senderID, ip: sock.remoteAddress, port: sock.remotePort }, myID);
        console.log("Refresh k-Bucket operation is performed");
      }
    }
  },

  handleWelcomePacket: function (data) {
    let numPeers = parseBitPacket(data, 9, 11);
    let peerList = [];
    for (let i = 0; i < numPeers; i++) {
      let offset = 32 + (i * 64); // 8 bytes = 64 bits per peer
      let ip = `${data[offset/8]}.${data[offset/8+1]}.${data[offset/8+2]}.${data[offset/8+3]}`;
      let port = data.readUInt16BE(offset/8 + 4);
      peerList.push({ ip, port, id: singleton.getPeerID(ip, port) });
    }
    return peerList;
  },

  parseBitPacket: (packet, offset, length) => parseBitPacket(packet, offset, length)
};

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
  let number = value.toString(2);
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