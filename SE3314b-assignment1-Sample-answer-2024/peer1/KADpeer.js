const net = require('net');
const singleton = require('./Singleton');
const handler = require('./ClientsHandler');

const args = process.argv;
const nameIdx = args.indexOf('-n');
const peerName = nameIdx > -1 ? args[nameIdx + 1] : "defaultPeer";
const joinIdx = args.indexOf('-p');
const joinAddr = joinIdx > -1 ? args[joinIdx + 1] : null;

singleton.init();
let dhtTable = new Array(32).fill(null); 
let myPort, myID;
const myIP = '127.0.0.1';

const server = net.createServer();
server.listen(0, myIP, () => {
    myPort = server.address().port;
    myID = singleton.getPeerID(myIP, myPort); 
    if (!joinAddr) {
        console.log(`This peer address is ${myIP}:${myPort} located at ${peerName} [${myID}]`);
    }

    if (joinAddr) initiateJoin(joinAddr);
});

server.on('connection', (sock) => {
    // Server Side Logic
    sock.on('data', (data) => {
        let version = handler.parseBitPacket(data, 0, 4);
        if (version !== 11) return;

        let msgType = handler.parseBitPacket(data, 4, 5);

        if (msgType === 2) { // Received Hello
            const senderName = getSenderName(data);
            const receivedPeers = handler.handleWelcomePacket(data);
            const senderPeer = receivedPeers[0] || {
                ip: sock.remoteAddress,
                port: sock.remotePort,
                id: singleton.getPeerID(sock.remoteAddress, sock.remotePort)
            };
            const advertisedPeers = receivedPeers.slice(1);

            console.log(`Connected from peer ${senderPeer.ip}:${senderPeer.port}`);
            console.log("");
            const senderBucketIndex = pushBucket(dhtTable, senderPeer, myID);
            printDHT();

            console.log(`Received Hello Message from ${senderName} ${senderPeer.id} along with DHT`);
            logPeerList(advertisedPeers);
            console.log("");

            advertisedPeers.forEach((peer) => pushBucket(dhtTable, peer, myID, senderBucketIndex));
            console.log("Refresh k-Bucket operation is performed");
            console.log("");
            printDHT();
        }
    });

    // Send Welcome immediately on connection
    let welcomePacket = handler.makeKadPacket(1, peerName, dhtTable);
    sock.write(welcomePacket);
});

function initiateJoin(addr) {
    const [host, port] = addr.split(':');
    const client = new net.Socket();
    let connectTimestamp = 0;

    client.connect(port, host, () => {
        connectTimestamp = singleton.getTimestamp();
    });

    client.on('data', (data) => {
        let msgType = handler.parseBitPacket(data, 4, 5);
        if (msgType === 1) { // Received Welcome
            const senderID = singleton.getPeerID(host, port);
            const senderName = getSenderName(data);
            const receivedPeers = handler.handleWelcomePacket(data);

            console.log(`Connected to ${senderName}:${port} at timestamp: ${connectTimestamp || singleton.getTimestamp()}`);
            console.log("");
            console.log(`This peer is ${myIP}:${myPort} located at ${peerName} [${myID}]`);
            console.log("");
            console.log(`Received Welcome Message from server ${senderID} along with DHT`);
            logPeerList(receivedPeers);
            console.log("");

            // Refresh with any peers sent in the welcome packet
            receivedPeers.forEach((peer) => pushBucket(dhtTable, peer, myID));
            pushBucket(dhtTable, {id: senderID, ip: host, port: port}, myID);

            console.log("Refresh k-Bucket operation is performed");
            console.log("");
            printDHT();

            sendHelloToPeers(client, host, port, receivedPeers);
            console.log("Hello packet has been sent.");
        }
    });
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
    // Calculate shared bits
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
            console.log(`Current value is closest, no update needed`);
            console.log("");
            return n;
        }

        const distP = BigInt("0b" + singleton.XORing(pIDBin, myIDBin));
        const distExisting = BigInt("0b" + singleton.XORing(singleton.Hex2Bin(T[n].id), myIDBin));

        if (distP < distExisting) { 
            T[n] = P;
            console.log(`${P.id} is closer than our current stored value, updating.`);
        } else {
            console.log(`Current value is closest, no update needed`);
        }
    }

    console.log("");
    return n;
}

function printDHT() {
    console.log("My DHT:");
    dhtTable.forEach((p, i) => { 
        if (p) console.log(`[P${i}, ${p.ip}:${p.port}, ${p.id}]`); 
    });
    console.log("");
}

function getSenderName(data) {
    const senderNameLen = handler.parseBitPacket(data, 20, 12);
    return data.slice(data.length - senderNameLen).toString();
}

function logPeerList(peers) {
    if (peers.length === 0) {
        console.log("[]");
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