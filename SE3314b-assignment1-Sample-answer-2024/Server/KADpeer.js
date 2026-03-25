let net = require('net'),
    singleton = require('./Singleton'),
    handler = require('./ClientsHandler');

// Command line arguments
const args = process.argv;
const nameIdx = args.indexOf('-n');
const peerName = nameIdx > -1 ? args[nameIdx + 1] : "defaultPeer";
const joinIdx = args.indexOf('-p');
const joinAddr = joinIdx > -1 ? args[joinIdx + 1] : null;

singleton.init();

let myIP = '127.0.0.1';
let dhtTable = new Array(32).fill(null); // 32 k-buckets

let imageDB = net.createServer();

// Listen on ephemeral port
imageDB.listen(0, myIP, () => {
    const myPort = imageDB.address().port;
    const myID = singleton.getPeerID(myIP, myPort);
    if (!joinAddr) {
        console.log(`This peer address is ${myIP}:${myPort} located at ${peerName} [${myID}]`);
    }

    // If -p is provided, join the network
    if (joinAddr) {
        const [targetIP, targetPort] = joinAddr.split(':');
        const client = new net.Socket();
        client.connect(targetPort, targetIP, () => {
            console.log('Connected to ${targetIP}:${targetPort} at timestamp: ${singleton.getTimestamp()}');
            // Join logic continues in handleClientJoining equivalent for P2P
        });
    }
});

imageDB.on('connection', function(sock) {
    // Task 1: Hangle incoming peer connections and Welcome message
    handler.handleClientJoining(sock);
});

// pushBucket method implementation
function pushBucket(T, P, myID) {
    const pIDBin = singleton.Hex2Bin(P.id);
    const myIDBin = singleton.Hex2Bin(myID);

    // Determine shared leftmost bits
    let n = 0;
    while (n < 32 && pIDBin[n] === myIDBin[n]) {
        n++;
    }

    if (T[n] === null) {
        T[n] = P;
        console.log('Bucket P${n} has no value, adding ${P.id}');
    }
    else {
        console.log('Bucket P${n} is full, checking if we need to change the stored value');
        const currentPeer = T[n];
        const distP = parseInt(singleton.XORing(pIDBin, myIDBin), 2);
        const distN = parseInt(singleton.XORing(singleton.Hex2Bin(currentPeer.id), myIDBin), 2);

        if (distP < distN) {
            T[n] = P;
            console.log('${P.id} is closer, updating bucker');
        }
        else {
            console.log('Current value is closest, no update needed');
        }
    }
}