const fs = require('fs');
const net = require('net');
const path = require('path');

const singleton = require('./Singleton');
const handler = require('./ClientsHandler');
const ITPpacket = require('./ITPResponse');

const PEER_SOCKET_PORTS = {
  peer1: 2011,
  peer2: 2013,
  peer3: 2087,
  peer4: 2045,
};

const CLIENT_IMAGE_TYPES = {
  1: 'PNG',
  2: 'BMP',
  3: 'TIFF',
  4: 'JPEG',
  5: 'GIF',
  15: 'RAW',
};

const SEARCH_IMAGE_TYPES = {
  BMP: 1,
  JPEG: 2,
  JPG: 2,
  GIF: 3,
  PNG: 4,
  TIFF: 5,
  RAW: 15,
};

const SEARCH_IMAGE_TYPE_NAMES = {
  1: 'BMP',
  2: 'JPEG',
  3: 'GIF',
  4: 'PNG',
  5: 'TIFF',
  15: 'RAW',
};

const SUPPORTED_IMAGE_EXTENSIONS = new Set(['.BMP', '.JPEG', '.JPG', '.GIF', '.PNG', '.TIFF', '.RAW']);
const IMAGE_PORT_MIN = 3001;
const IMAGE_PORT_MAX = 4999;

const args = process.argv;
const nameIdx = args.indexOf('-n');
const peerName = nameIdx > -1 ? args[nameIdx + 1] : 'defaultPeer';
const joinIdx = args.indexOf('-p');
const joinAddr = joinIdx > -1 ? args[joinIdx + 1] : null;

const peerSocketPort = PEER_SOCKET_PORTS[peerName];
if (!peerSocketPort) {
  throw new Error(`Unknown peer name: ${peerName}`);
}

singleton.init();

let dhtTable = new Array(32).fill(null);
let localKeys = scanLocalKeys();
let clientStates = new Map();
let pendingClientQuery = null;

let myPort = peerSocketPort;
let myID = null;
let myImagePort = null;
const myIP = '127.0.0.1';

let peerSocketReady = false;
let imageSocketReady = false;
let startupComplete = false;

const peerServer = net.createServer();
const imageServer = net.createServer();

peerServer.listen(myPort, myIP, () => {
  myID = singleton.getPeerID(myIP, myPort);
  peerSocketReady = true;
  completeStartup();
});

listenOnRandomImagePort(imageServer, myIP, () => {
  myImagePort = imageServer.address().port;
  imageSocketReady = true;
  completeStartup();
});

peerServer.on('connection', (sock) => {
  sock.on('data', (data) => {
    handlePeerPacket(sock, data);
  });

  const welcomePacket = handler.makeKadPacket(1, peerName, dhtTable);
  sock.write(welcomePacket);
});

imageServer.on('connection', (sock) => {
  assignClientState(sock);

  sock.on('data', (data) => {
    handleImageQuery(data, sock);
  });

  sock.on('close', () => {
    handleClientLeaving(sock);
  });
});

function completeStartup() {
  if (!peerSocketReady || !imageSocketReady || startupComplete) {
    return;
  }

  startupComplete = true;
  console.log('ImageDB server is started at timestamp: ' + singleton.getTimestamp() + ' and is listening on ' + myIP + ':' + myImagePort);

  if (!joinAddr) {
    console.log(`This peer address is ${myIP}:${myPort} located at ${peerName} [${myID}]`);
  }

  if (joinAddr) {
    initiateJoin(joinAddr);
  }
}

function handlePeerPacket(sock, data) {
  const version = handler.parseBitPacket(data, 0, 4);
  if (version !== 11) {
    return;
  }

  const messageType = handler.parseBitPacket(data, 4, 5);
  if (messageType === 6) {
    forwardImageToWaitingClient(data);
    return;
  }

  if (messageType === 4) {
    handleSearchRequest(data);
    return;
  }

  if (messageType !== 2) {
    return;
  }

  const senderName = getSenderName(data);
  const receivedPeers = handler.handleWelcomePacket(data);
  const senderPeer = receivedPeers[0] || {
    ip: sock.remoteAddress,
    port: sock.remotePort,
    id: singleton.getPeerID(sock.remoteAddress, sock.remotePort),
  };
  const advertisedPeers = receivedPeers.slice(1);

  console.log(`Connected from peer ${senderPeer.ip}:${senderPeer.port}`);
  console.log('');
  const senderBucketIndex = pushBucket(dhtTable, senderPeer, myID);
  printDHT();

  console.log(`Received Hello Message from ${senderName} ${senderPeer.id} along with DHT`);
  logPeerList(advertisedPeers);
  console.log('');

  advertisedPeers.forEach((peer) => pushBucket(dhtTable, peer, myID, senderBucketIndex));
  console.log('Refresh k-Bucket operation is performed');
  console.log('');
  printDHT();
}

function handleImageQuery(data, sock) {
  const requestVersion = parseBitPacket(data, 0, 4);
  if (requestVersion !== 11) {
    const state = clientStates.get(sock);
    if (state) {
      state.suppressCloseLog = true;
    }
    console.log('The protocol version is not supported');
    sock.end();
    return;
  }

  const request = parseImageRequest(data);
  if (!request) {
    console.log('Invalid file name');
    sendImagePacket(sock, 3, Buffer.alloc(0));
    return;
  }

  console.log('\nITP packet received:');
  printPacketBit(data);

  const state = clientStates.get(sock);
  if (state && !state.loggedConnection) {
    console.log('\n' + state.name + ' is connected at timestamp: ' + state.connectedAt);
    state.loggedConnection = true;
  }
  console.log(
    '\n' +
      state.name +
      ' requests:' +
      '\n    --ITP version: ' + request.version +
      '\n    --Timestamp: ' + request.timestamp +
      '\n    --Request type: ' + request.requestType +
      '\n    --Image file extension(s): ' + request.extension +
      '\n    --Image file name: ' + request.baseName +
      '\n'
  );

  if (!isValidImageBaseName(request.baseName)) {
    console.log('Invalid file name');
    sendImagePacket(sock, 3, Buffer.alloc(0));
    return;
  }

  const localImage = findLocalImage(request.fileName);
  if (localImage) {
    sendImagePacket(sock, 5, readImage(localImage.name));
    return;
  }

  const targetID = singleton.getKeyID(request.fileName);
  const closestPeer = findClosestPeer(targetID);
  if (!closestPeer) {
    console.log('Image not found');
    sendImagePacket(sock, 2, Buffer.alloc(0));
    return;
  }

  pendingClientQuery = {
    socket: sock,
    fileName: request.fileName,
  };

  const searchPeers = [{ ip: myIP, port: myPort, id: myID }, ...dhtTable.filter((peer) => peer !== null)];
  const searchPacket = handler.makeKadPacket(4, peerName, searchPeers, {
    originIP: myIP,
    originPort: myPort,
    imgName: request.baseName,
    imgType: SEARCH_IMAGE_TYPES[request.extension],
  });

  console.log('Sending kadPTP request message to ' + closestPeer.ip + ':' + closestPeer.port);
  sendPacketToPeer(closestPeer, searchPacket);
}

function handleSearchRequest(data) {
  const searchRequest = handler.parseSearchPacket(data);
  const requestedFileName = `${searchRequest.imgName}.${SEARCH_IMAGE_TYPE_NAMES[searchRequest.imgType]}`;
  const senderPeer = searchRequest.peers[0];
  const localImage = findLocalImage(requestedFileName);

  if (senderPeer) {
    console.log('Received kadPTP search request from ' + senderPeer.ip + ':' + senderPeer.port);
  }

  if (localImage) {
    sendImageToOriginator(searchRequest.originIP, searchRequest.originPort, localImage.name);
    return;
  }

  const excludedPeers = new Set([`${searchRequest.originIP}:${searchRequest.originPort}`]);
  if (senderPeer) {
    excludedPeers.add(`${senderPeer.ip}:${senderPeer.port}`);
  }

  const targetID = singleton.getKeyID(requestedFileName);
  const closestPeer = findClosestPeer(targetID, excludedPeers);
  if (!closestPeer) {
    console.log('Image not found');
    sendNotFoundToOriginator(searchRequest.originIP, searchRequest.originPort);
    return;
  }

  const searchPeers = [{ ip: myIP, port: myPort, id: myID }, ...dhtTable.filter((peer) => peer !== null)];
  const forwardPacket = handler.makeKadPacket(4, peerName, searchPeers, {
    originIP: searchRequest.originIP,
    originPort: searchRequest.originPort,
    imgName: searchRequest.imgName,
    imgType: searchRequest.imgType,
  });

  console.log('Sending kadPTP request message to ' + closestPeer.ip + ':' + closestPeer.port);
  sendPacketToPeer(closestPeer, forwardPacket);
}

function forwardImageToWaitingClient(data) {
  if (!pendingClientQuery || pendingClientQuery.socket.destroyed) {
    pendingClientQuery = null;
    return;
  }

  console.log('ITP packet response received to forward the image to the client');
  const response = ITPpacket.parsePacket(data);
  if (response.payloadSize === 0) {
    console.log('Image not found');
    sendImagePacket(pendingClientQuery.socket, 2, Buffer.alloc(0));
  } else {
    sendImagePacket(pendingClientQuery.socket, 5, response.payload);
  }
  pendingClientQuery = null;
}

function initiateJoin(addr) {
  const joinTarget = parseJoinAddress(addr);
  if (!joinTarget) {
    console.log('Invalid peer address. Use <ip>:<port>, for example 127.0.0.1:2013');
    process.exit(1);
  }

  const { host, port } = joinTarget;
  const client = new net.Socket();
  let connectTimestamp = 0;

  client.connect(port, host, () => {
    connectTimestamp = singleton.getTimestamp();
  });

  client.on('data', (data) => {
    const msgType = handler.parseBitPacket(data, 4, 5);
    if (msgType !== 1) {
      return;
    }

    const senderID = singleton.getPeerID(host, port);
    const senderName = getSenderName(data);
    const receivedPeers = handler.handleWelcomePacket(data);

    console.log(`Connected to ${senderName}:${port} at timestamp: ${connectTimestamp || singleton.getTimestamp()}`);
    console.log('');
    console.log(`This peer is ${myIP}:${myPort} located at ${peerName} [${myID}]`);
    console.log('');
    console.log(`Received Welcome Message from server ${senderID} along with DHT`);
    logPeerList(receivedPeers);
    console.log('');

    receivedPeers.forEach((peer) => pushBucket(dhtTable, peer, myID));
    pushBucket(dhtTable, { id: senderID, ip: host, port: port }, myID);

    console.log('Refresh k-Bucket operation is performed');
    console.log('');
    printDHT();

    sendHelloToPeers(client, host, port, receivedPeers);
    console.log('Hello packet has been sent.');
  });
}

function parseJoinAddress(addr) {
  if (!addr) {
    return null;
  }

  if (addr.includes(':')) {
    const [host, portText] = addr.split(':');
    const port = Number(portText);
    if (!host || !Number.isInteger(port) || port <= 0) {
      return null;
    }

    return { host, port };
  }

  const ipv4WithPort = addr.match(/^((?:\d{1,3}\.){3}\d{1,3})\.(\d+)$/);
  if (!ipv4WithPort) {
    return null;
  }

  const host = ipv4WithPort[1];
  const port = Number(ipv4WithPort[2]);
  if (!Number.isInteger(port) || port <= 0) {
    return null;
  }

  return { host, port };
}

function sendHelloToPeers(joinClient, host, port, peers) {
  const helloDht = [{ ip: myIP, port: myPort, id: myID }, ...dhtTable.filter((peer) => peer !== null)];
  const helloPacket = handler.makeKadPacket(2, peerName, helloDht);
  const knownTargets = new Set();

  sendHelloPacket(joinClient, helloPacket);
  knownTargets.add(`${host}:${port}`);

  peers.forEach((peer) => {
    const peerAddress = `${peer.ip}:${peer.port}`;
    if (peerAddress === `${myIP}:${myPort}` || knownTargets.has(peerAddress)) {
      return;
    }

    knownTargets.add(peerAddress);
    const client = new net.Socket();
    client.on('error', () => {});
    client.connect(peer.port, peer.ip, () => {
      sendHelloPacket(client, helloPacket);
    });
  });
}

function sendHelloPacket(client, packet) {
  client.write(packet);
  client.end();
}

function pushBucket(T, P, myID, fallbackBucketIndex = null) {
  const pIDBin = singleton.Hex2Bin(P.id);
  const myIDBin = singleton.Hex2Bin(myID);
  let n = 0;
  let usesFallbackBucket = false;
  while (n < 32 && pIDBin[n] === myIDBin[n]) n++;

  if (n >= T.length) {
    n = fallbackBucketIndex ?? findFallbackBucketIndex(T);
    usesFallbackBucket = true;
  }

  if (T[n] === null) {
    T[n] = P;
    console.log(`Bucket P${n} has no value, adding ${P.id}`);
  } else {
    console.log(`Bucket P${n} is full, checking if we need to change the stored value`);
    if (usesFallbackBucket) {
      console.log('Current value is closest, no update needed');
      console.log('');
      return n;
    }

    const distP = BigInt('0b' + singleton.XORing(pIDBin, myIDBin));
    const distExisting = BigInt('0b' + singleton.XORing(singleton.Hex2Bin(T[n].id), myIDBin));

    if (distP < distExisting) {
      T[n] = P;
      console.log(`${P.id} is closer than our current stored value, updating.`);
    } else {
      console.log('Current value is closest, no update needed');
    }
  }

  console.log('');
  return n;
}

function printDHT() {
  console.log('My DHT:');
  dhtTable.forEach((peer, index) => {
    if (peer) {
      console.log(`[P${index}, ${peer.ip}:${peer.port}, ${peer.id}]`);
    }
  });
  console.log('');
}

function getSenderName(data) {
  const senderNameLen = handler.parseBitPacket(data, 20, 12);
  return data.slice(data.length - senderNameLen).toString();
}

function logPeerList(peers) {
  if (peers.length === 0) {
    console.log('[]');
    return;
  }

  peers.forEach((peer) => {
    console.log(`[${peer.ip}:${peer.port}, ${peer.id}]`);
  });
}

function findFallbackBucketIndex(table) {
  const occupiedBucketIndex = table.findIndex((peer) => peer !== null);
  return occupiedBucketIndex === -1 ? 0 : occupiedBucketIndex;
}

function scanLocalKeys() {
  return fs.readdirSync(__dirname)
    .filter((fileName) => SUPPORTED_IMAGE_EXTENSIONS.has(path.extname(fileName).toUpperCase()))
    .map((fileName) => ({
      id: singleton.getKeyID(fileName),
      name: fileName,
    }));
}

function assignClientState(sock) {
  sock.id = sock.remoteAddress + ':' + sock.remotePort;
  const connectedAt = singleton.getTimestamp();
  const state = {
    name: 'Client-' + connectedAt,
    connectedAt,
    loggedConnection: false,
    suppressCloseLog: false,
  };
  clientStates.set(sock, state);
  return state;
}

function handleClientLeaving(sock) {
  const state = clientStates.get(sock);
  if (state && !state.suppressCloseLog && state.loggedConnection) {
    console.log(state.name + ' closed the connection');
  }

  if (state) {
    clientStates.delete(sock);
  }

  if (pendingClientQuery && pendingClientQuery.socket === sock) {
    pendingClientQuery = null;
  }
}

function parseImageRequest(data) {
  const version = parseBitPacket(data, 0, 4);
  const requestTypeCode = parseBitPacket(data, 30, 2);
  const timestamp = parseBitPacket(data, 32, 32);
  const imageTypeCode = parseBitPacket(data, 64, 4);
  const extension = CLIENT_IMAGE_TYPES[imageTypeCode];
  if (!extension) {
    return null;
  }

  const baseNameLength = parseBitPacket(data, 68, 28);
  const baseName = bytesToString(data.slice(12, 12 + baseNameLength));
  const requestNames = {
    0: 'Query',
    1: 'Found',
    2: 'Not found',
    3: 'Busy',
  };

  return {
    version,
    requestType: requestNames[requestTypeCode],
    timestamp,
    baseName,
    extension,
    fileName: `${baseName}.${extension}`,
  };
}

function bytesToString(array) {
  let result = '';
  for (let i = 0; i < array.length; ++i) {
    result += String.fromCharCode(array[i]);
  }
  return result;
}

function readImage(fileName) {
  return fs.readFileSync(path.join(__dirname, fileName));
}

function findLocalImage(fileName) {
  return localKeys.find((key) => key.name.toUpperCase() === fileName.toUpperCase()) || null;
}

function isValidImageBaseName(baseName) {
  return typeof baseName === 'string' && baseName.length > 0 && !/[<>:"/\\|?*\x00-\x1F]/.test(baseName);
}

function findClosestPeer(targetID, excludedPeers = new Set()) {
  let closestPeer = null;
  let closestDistance = null;
  const targetBinary = singleton.Hex2Bin(targetID);

  dhtTable.forEach((peer) => {
    if (!peer) {
      return;
    }

    const peerAddress = `${peer.ip}:${peer.port}`;
    if (excludedPeers.has(peerAddress)) {
      return;
    }

    const distance = BigInt('0b' + singleton.XORing(singleton.Hex2Bin(peer.id), targetBinary));
    if (closestPeer === null || distance < closestDistance) {
      closestPeer = peer;
      closestDistance = distance;
    }
  });

  return closestPeer;
}

function sendPacketToPeer(peer, packet) {
  const socket = new net.Socket();
  socket.on('error', () => {});
  socket.connect(peer.port, peer.ip, () => {
    socket.write(packet);
    socket.end();
  });
}

function sendImagePacket(sock, responseType, payload) {
  sock.write(ITPpacket.getPacket(responseType, singleton.getSequenceNumber(), true, payload));
  sock.end();
}

function sendImageToOriginator(ip, port, fileName) {
  const payload = readImage(fileName);

  const socket = new net.Socket();
  socket.on('error', () => {});
  socket.connect(port, ip, () => {
    socket.write(ITPpacket.getPacket(6, singleton.getSequenceNumber(), true, payload));
    socket.end();
  });
}

function sendNotFoundToOriginator(ip, port) {
  const socket = new net.Socket();
  socket.on('error', () => {});
  socket.connect(port, ip, () => {
    socket.write(ITPpacket.getPacket(6, singleton.getSequenceNumber(), true, Buffer.alloc(0)));
    socket.end();
  });
}

function listenOnRandomImagePort(server, host, onReady, attempts = 0) {
  const port = randomPortInRange();

  const onError = (error) => {
    server.removeListener('error', onError);
    if (error.code === 'EADDRINUSE' && attempts < 25) {
      listenOnRandomImagePort(server, host, onReady, attempts + 1);
      return;
    }

    throw error;
  };

  server.once('error', onError);
  server.listen(port, host, () => {
    server.removeListener('error', onError);
    onReady();
  });
}

function randomPortInRange() {
  return Math.floor(Math.random() * ((IMAGE_PORT_MAX - IMAGE_PORT_MIN) + 1)) + IMAGE_PORT_MIN;
}

function parseBitPacket(packet, offset, length) {
  let number = '';
  for (let i = 0; i < length; i++) {
    const bytePosition = Math.floor((offset + i) / 8);
    const bitPosition = 7 - ((offset + i) % 8);
    const bit = (packet[bytePosition] >> bitPosition) % 2;
    number = (number << 1) | bit;
  }
  return number;
}

function printPacketBit(packet) {
  let bitString = '';

  for (let i = 0; i < packet.length; i++) {
    let b = '00000000' + packet[i].toString(2);
    if (i > 0 && i % 4 == 0) bitString += '\n';
    bitString += ' ' + b.substr(b.length - 8);
  }
  console.log(bitString);
}
