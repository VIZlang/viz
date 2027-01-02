// The storage engine of the durable runtime (milestone M5 of docs/design/durable-proof.md, section 9): the store
// interface on files (section 6, with the fencing layout of docs/design/durable-op6.md section 4), the lock by
// generation (section 7), and the file-system interface it runs on. Gated by test/durable-engine.ts (G3, G4, G5, G8).
export { Engine, EngineError, LogChanged, SIZES, View, segName, baseName, bodyName, type EngineOptions, type Report } from "./engine.js";
export { acquire, ownerOf, release, unlinkQuiet, type Acquired, type LockOptions, type Owner } from "./lock.js";
export { RealFS, fsError, codeOf, heldUp, type EngineFS } from "./fs.js";
export { FILL, FORMAT, FT, MAGIC, SECTOR, at, classify, encodeFrame, formatOf, frameOf, laterAppend, placed, scan, unplaced, validAfter, wideFrame, type At, type Frame, type FrameType, type Of, type Tail } from "./frame.js";
