// Session server entry. Original MIT code.
// This server starts in TypeScript. Move it to Rust only after a measurement
// shows the TypeScript server is too slow. Do not guess that number.
//
// The body cap lives in one place: frontend/runtime/session.js.
// This module re-exports it so the server and the browser share MAX_SESSION_BODIES.

export {
  MAX_SESSION_BODIES,
  isSessionBody,
  sessionBodyCount,
  admitSessionBody,
} from "../frontend/runtime/session.js";
