let net = require("net");
let fs = require("fs");
let open = require("open");
let ITPpacket = require("./ITPRequest"),
  singleton = require("./Singleton");

let hostserverIPandPort = process.argv[3].split(":");
let imageName = process.argv[5];
let ITPVersion = process.argv[7];

let PORT = hostserverIPandPort[1];
let HOST = hostserverIPandPort[0];
let requestedVersion = Number(ITPVersion);

singleton.init();
ITPpacket.init(ITPVersion, imageName, singleton.getTimestamp());

let client = new net.Socket();
let responseName = {
  0: "Query",
  5: "Forward to Client",
  6: "Forward to Originator",
};
const chunks = [];
let warnedUnsupported = false;

client.connect(PORT, HOST, function () {
  if (requestedVersion === 11) {
    console.log("Connected to ImageDB server on: " + HOST + ":" + PORT);
  }
  client.write(ITPpacket.getBytePacket());
});

client.on("data", (chunk) => {
  chunks.push(chunk);
});

client.on("end", () => {
  if (chunks.length === 0) {
    if (!warnedUnsupported) {
      console.log("The protocol version is not supported");
      warnedUnsupported = true;
    }
    return;
  }

  const responsePacket = Buffer.concat(chunks);
  let header = responsePacket.slice(0, 12);
  let payloadSize = parseBitPacket(header, 33, 31);
  let payload = responsePacket.slice(12, 12 + payloadSize);

  console.log("\nITP packet header received:");
  printPacketBit(header);

  fs.writeFileSync(imageName, payload);

  (async () => {
    await open(imageName, { wait: true });
    process.exit(1);
  })();

  console.log("\nServer sent:");
  console.log("    --ITP version = " + parseBitPacket(header, 0, 4));
  console.log(
    "    --Response Type = " + responseName[parseBitPacket(header, 4, 5)]
  );
  console.log("    --Sequence Number = " + parseBitPacket(header, 9, 23));
  console.log("    --Last Packet = " + parseBitPacket(header, 32, 1));
  console.log("    --Payload Size = " + payloadSize);
  console.log();

  client.end();
});

client.on("close", function () {
  if (!warnedUnsupported) {
    console.log("Connection closed");
  }
});

function parseBitPacket(packet, offset, length) {
  let number = "";
  for (var i = 0; i < length; i++) {
    let bytePosition = Math.floor((offset + i) / 8);
    let bitPosition = 7 - ((offset + i) % 8);
    let bit = (packet[bytePosition] >> bitPosition) % 2;
    number = (number << 1) | bit;
  }
  return number;
}

function printPacketBit(packet) {
  var bitString = "";

  for (var i = 0; i < packet.length; i++) {
    var b = "00000000" + packet[i].toString(2);
    if (i > 0 && i % 4 == 0) bitString += "\n";
    bitString += " " + b.substr(b.length - 8);
  }
  console.log(bitString);
}

