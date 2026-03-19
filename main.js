#!/usr/bin/env node
import process from "node:process";
import {
  resolve as resolvePath,
  isAbsolute as isAbsolutePath,
} from "node:path";

import TinyLocalHTTPServer from "./TinyLocalHTTPServer.js";

const EXIT_SUCCESS = 0;
const EXIT_FAILURE = 1;

const SIGNAL_TERMINAL_INTERRUPT = "SIGINT"; // stop what you're doing; traditionally Control-C
const SIGNAL_TERMINAL_SUSPEND = "SIGTSTP"; // suspend gracefully; traditionally Control-Z
const SIGNAL_TERMINAL_QUIT = "SIGQUIT"; // terminate ungracefully; traditionally Control-Backslash

const SIGNAL_TERMINATE = "SIGTERM"; // terminate gracefully
const SIGNAL_USER_2 = "SIGUSR2"; // node uses SIGUSR1 for its debugger
const SIGNAL_STOP = "SIGSTOP"; // suspend process; can't be handled or ignored
const SIGNAL_CONTINUE = "SIGCONT"; // continue process if stopped
const SIGNAL_TERMINAL_HANGUP = "SIGHUP"; // disconnected from controlling terminal
const SIGNAL_TERMINAL_BACKGROUND_OUTPUT = "SIGTTOU"; // tried to write to terminal while in background

const [ , , port = 0, dir = ""] = process.argv;
const serverDir = (isAbsolutePath(dir) ? dir : resolvePath(process.cwd(), dir));
process.chdir(serverDir);
const server = new TinyLocalHTTPServer({ port });

let stopping = false;
let starting = false;

const printServerInfo = (() => {
  if (server.listening) {
    if (stopping) {
      console.info("TinyLocalHTTPServer: Waiting for server to stop.");
    } else {
      console.info(`TinyLocalHTTPServer: Serving <${serverDir}> at <${server.rootURL}>.`);
    }
  } else if (starting) {
    console.info("TinyLocalHTTPServer: Waiting for server to start.");
  } else {
    console.info("TinyLocalHTTPServer: Stopped.");
  }
});
process.on(SIGNAL_USER_2, printServerInfo);

const startServer = (async () => {
  if (starting) {
    console.log("TinyLocalHTTPServer: Already waiting for server to start.");
    return await server.start();
  }
  if (server.listening) {
    if (! stopping) {
      console.log("TinyLocalHTTPServer: Already started.");
      return;
    }
    console.log("TinyLocalHTTPServer: Interrupted while waiting for server to stop.")
    stopping = false;
  }
  console.log("TinyLocalHTTPServer: Starting server…");
  starting = true;
  try {
    await server.start();
  } finally {
    starting = false;
  }
  printServerInfo();
});

const stopServer = (async () => {
  if (stopping) {
    console.log("TinyLocalHTTPServer: Already waiting for server to stop.");
    return await server.stop();
  }
  if (! server.listening) {
    if (! starting) {
      console.log("TinyLocalHTTPServer: Already stopped.");
      return;
    }
    console.log("TinyLocalHTTPServer: Interrupted while waiting for server to start.");
    starting = false;
  }
  console.log("TinyLocalHTTPServer: Stopping server…");
  stopping = true;
  try {
    server.closeAllConnections();
    await server.stop();
  } finally {
    stopping = false;
  }
  printServerInfo();
});

process.on(SIGNAL_TERMINATE, (async () => {
  console.debug("TinyLocalHTTPServer: Received SIGTERM.");
  if (server.listening) await stopServer();
  console.log("TinyLocalHTTPServer: Terminating.");
  return process.exit(EXIT_SUCCESS);
}));

process.on(SIGNAL_TERMINAL_QUIT, (() => {
  console.debug("TinyLocalHTTPServer: Received SIGQUIT.");
  console.info("TinyLocalHTTPServer: Terminating immediately without closing connections.");
  return process.exit(EXIT_FAILURE);
}));

process.on(SIGNAL_TERMINAL_INTERRUPT, (async () => {
  console.debug("TinyLocalHTTPServer: Received SIGINT.");
  if (server.listening) await stopServer();
  // sometimes node.js leaves the terminal in raw mode??? ugh why
  /*
  if (process.stdout.isTTY) {
    console.log("TinyLocalHTTPServer: Resetting the terminal because Node won't do it ☹");
    // practically every terminal emulator should support the VT100 "reset" escape sequence
    await new Promise((resolve, reject) => process.stdout.write("\x1bc", "utf8", ((error) => (error ? reject(error) : resolve()))));
    }
  */
  console.log("TinyLocalHTTPServer: Terminating.");
  return process.exit(EXIT_SUCCESS);
}));

process.on(SIGNAL_TERMINAL_SUSPEND, (async () => {
  console.debug("TinyLocalHTTPServer: Received SIGTSTP.");
  if (server.listening) await stopServer();
  console.log("TinyLocalHTTPServer: Suspending process.");
  return process.kill(process.pid, SIGNAL_STOP);
}));

process.on(SIGNAL_CONTINUE, (() => {
  console.debug("TinyLocalHTTPServer: Received SIGCONT.");
  return startServer();
}));

// process.on(SIGNAL_TERMINAL_HANGUP, (() => {
//   console.debug("TinyLocalHTTPServer: Received SIGHUP.");
// }));

// process.on(SIGNAL_TERMINAL_BACKGROUND_OUTPUT, (() => {
//   console.debug("TinyLocalHTTPServer: Received SIGTTOU.");
// }));

await startServer();
