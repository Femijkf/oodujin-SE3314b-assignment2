// Client-side modules for TCP communication, saving files, opening images, and request generation.
let net = require("net");
let fs = require("fs");
let open = require("open");
let ITPpacket = require("./ITPRequest"),
  singleton = require("./Singleton");

// Command-line arguments: target server, requested image name, and protocol version.
let hostserverIPandPort = process.argv[3].split(":");
let imageName = process.argv[5];
let ITPVersion = process.argv[7];

// Parsed server connection information.
let PORT = hostserverIPandPort[1];
let HOST = hostserverIPandPort[0];
let requestedVersion = Number(ITPVersion);

// Initialize timestamp/sequence state and build the outgoing request packet.
singleton.init();
ITPpacket.init(ITPVersion, imageName, singleton.getTimestamp());

// TCP client socket used to contact the peer image server.
let client = new net.Socket();
// Human-readable names for response-type codes used in Task 2.
let responseName = {
  0: "Query",
  2: "Not found",
  3: "Invalid file name",
  5: "Forward to Client",
  6: "Forward to Originator",
};
// Response chunks are buffered until the connection ends.
const chunks = [];
// Tracks whether the invalid-version warning has already been printed.
let warnedUnsupported = false;

// Opens the TCP connection and sends the image request packet.
client.connect(PORT, HOST, function () {
  if (requestedVersion === 11) {
    console.log("Connected to ImageDB server on: " + HOST + ":" + PORT);
  }
  client.write(ITPpacket.getBytePacket());
});

// Appends each received response chunk for later parsing.
client.on("data", (chunk) => {
  chunks.push(chunk);
});

// Parses and handles the complete response once the server closes the connection.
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
  let responseType = parseBitPacket(header, 4, 5);
  let payloadSize = parseBitPacket(header, 33, 31);
  let payload = responsePacket.slice(12, 12 + payloadSize);

  console.log("\nITP packet header received:");
  printPacketBit(header);

  if (responseType === 5 && payloadSize > 0) {
    fs.writeFileSync(imageName, payload);

    (async () => {
      await open(imageName, { wait: true });
      process.exit(1);
    })();
  }

  console.log("\nServer sent:");
  console.log("    --ITP version = " + parseBitPacket(header, 0, 4));
  console.log("    --Response Type = " + responseName[responseType]);
  console.log("    --Sequence Number = " + parseBitPacket(header, 9, 23));
  console.log("    --Last Packet = " + parseBitPacket(header, 32, 1));
  console.log("    --Payload Size = " + payloadSize);
  console.log();

  if (responseType === 2) {
    console.log("Image not found");
  } else if (responseType === 3) {
    console.log("Invalid file name");
  }

  client.end();
});

// Prints the connection close message when the session was not an invalid-version rejection.
client.on("close", function () {
  if (!warnedUnsupported) {
    console.log("Connection closed");
  }
});

// Reads a numeric field from a specific bit range in a buffer.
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

// Prints a packet buffer as formatted bits for console output.
function printPacketBit(packet) {
  var bitString = "";

  for (var i = 0; i < packet.length; i++) {
    var b = "00000000" + packet[i].toString(2);
    if (i > 0 && i % 4 == 0) bitString += "\n";
    bitString += " " + b.substr(b.length - 8);
  }
  console.log(bitString);
}

