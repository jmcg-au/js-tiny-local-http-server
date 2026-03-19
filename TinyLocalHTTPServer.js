import { STATUS_CODES as HTTP_STATUS_CODES, Server as HTTPServer } from "node:http";
import { join as joinPath } from "node:path";
import { stat, lstat, readFile, readdir } from "node:fs/promises";
import { Buffer } from "node:buffer";
import { platform as nodePlatform, versions as nodeVersions } from "node:process";

const SERVER_NAME = `TinyLocalHTTPServer 1.0.0 / node ${nodeVersions.node} (${nodePlatform}) `;

const IPV6_ADDRESS = "::1";

const HTTP_DEFAULT_PORT = 80;
const HTTP_METHOD_GET = "GET";
const HTTP_METHOD_HEAD = "HEAD";
const HTTP_METHOD_OPTIONS = "OPTIONS";

const ERROR_UNKNOWN = "UNKNOWN";
const ERROR_TODO = "TODO";
const ERROR_INTERNAL = "INTERNAL";
const ERROR_BAD_METHOD = "BAD_METHOD";
const ERROR_FILESYSTEM = "FILESYSTEM";
const ERROR_FILE_NOT_FOUND = "FILE_NOT_FOUND";
const ERROR_PATH_FORBIDDEN = "PATH_FORBIDDEN";
const ERROR_FILE_TYPE = "FILE_TYPE";
const ERROR_BROKEN_SYMLINK = "BROKEN_SYMLINK";

// File type characters are the same as those used by GNU `ls`
const FILE_TYPE_REGULAR = "-";
const FILE_TYPE_DEVICE_BLOCK = "b";
const FILE_TYPE_DEVICE_CHAR = "c";
const FILE_TYPE_DIRECTORY = "d";
const FILE_TYPE_SYMLINK = "l";
const FILE_TYPE_PIPE = "p";
const FILE_TYPE_SOCKET = "s";
const FILE_TYPE_UNKNOWN = "?";

const FILE_TYPE_NAMES = new Map([
  [FILE_TYPE_REGULAR, "regular file"],
  [FILE_TYPE_DIRECTORY, "directory"],
  [FILE_TYPE_SYMLINK, "symbolic link"],
  [FILE_TYPE_DEVICE_CHAR, "character device"],
  [FILE_TYPE_DEVICE_BLOCK, "block device"],
  [FILE_TYPE_SOCKET, "socket"],
  [FILE_TYPE_PIPE, "pipe"],
]);

const FILE_SIZE_SUFFIXES = [ "B", "KiB", "MiB", "GiB", "TiB", "Pib" ];
const FILE_SIZE_BASE = 1024;

const CSS_CLASS_FILE_TYPE = "file-type";
const CSS_CLASS_FILE_SIZE = "file-size";
const CSS_CLASS_FILE_LAST_MODIFIED = "file-last-modified";
const CSS_CLASS_FILE_NAME = "file-name";

const ERROR_RESPONSES = new Map([
  [ERROR_UNKNOWN, [500, "Something went wrong, but we're not sure what."]],
  [ERROR_TODO, [500, "The server should have generated a different response, but this feature hasn't been implemented yet."]],
  [ERROR_INTERNAL, [500, "An unhandled error occurred on the server side."]],
  [ERROR_BAD_METHOD, [501, "This server only accepts GET, HEAD, and OPTIONS requests."]],
  [ERROR_FILESYSTEM, [500, "A filesystem error occurred while trying to access the requested path."]],
  [ERROR_FILE_NOT_FOUND, [404, "No file was found at the requested path."]],
  [ERROR_PATH_FORBIDDEN, [403, "Access to the requested path is not permitted."]],
  [ERROR_FILE_TYPE, [403, "The resource at the requested path is not a regular file or a directory."]],
  [ERROR_BROKEN_SYMLINK, [404, "The resource at the requested path is a broken symbolic link."]],
]);

const INDEX_FILE_NAME = "index.html";
const FILE_EXTENSION_CONTENT_TYPES = new Map([
  ["", "application/octet-stream"],
  ["html", "text/html; charset=utf-8"],
  ["htm", "text/html; charset=utf-8"],
  ["js", "text/javascript; charset=utf-8"],
  ["mjs", "text/javascript; charset=utf-8"],
  ["cjs", "text/javascript; charset=utf-8"],
  ["json", "application/json; charset=utf-8"],
  ["css", "text/css; charset=utf-8"],
  ["txt", "text/plain; charset=utf-8"],
  ["md", "text/markdown; charset=utf-8"],
  ["xml", "text/xml; charset=utf-8"],
  ["svg", "image/svg+xml; charset=utf-8"],
  ["png", "image/png"],
  ["jpg", "image/jpeg"],
  ["jpeg", "image/jpeg"],
  ["gif", "image/gif"],
]);

const DATE_TIME_FORMAT = new Intl.DateTimeFormat("en", {
  calendar: "iso8601",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hourCycle: "h23",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});

const formatDateTime = ((date) => {
  const parts = {};
  for (const { type, value } of DATE_TIME_FORMAT.formatToParts(date)) {
    if (type === "literal") continue;
      parts[type] = value;
  }
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second}`;
});

const formatFileSize = ((bytes) => {
  if ((typeof bytes) !== "number") throw new TypeError("File size must be a number.");
  if (Number.isNaN(bytes)) throw new RangeError("File size must not be ‘NaN’.");
  if (! Number.isFinite(bytes)) throw new RangeError("File size must be finite.");
  if (bytes < 0) throw new RangeError("File size must be non‐negative.");
  let index = 0;
  let sizeInUnits = bytes;
  while ((sizeInUnits >= FILE_SIZE_BASE) && (index < (FILE_SIZE_SUFFIXES.length - 1))) {
    sizeInUnits = Math.floor(sizeInUnits / FILE_SIZE_BASE);
    index++;
  }
  return `${sizeInUnits} ${FILE_SIZE_SUFFIXES[index]}`;
});

const sanitiseForHTML = ((string) => string.replaceAll("&", "&amp;").replaceAll("\"", "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;"));

export default class TinyLocalHTTPServer extends HTTPServer {

  #handleConnection(socket) {
    const { remoteFamily: family, remoteAddress: address, remotePort: port } = socket;
    const addressString = `family ${family}, address ${address}, port ${port}`;
    socket.on("error", ((error) => {
      // Don't complain about sockets being closed because no more requests came through.
      if (error.code === "ERR_HTTP_REQUEST_TIMEOUT") return;
      console.error(`TinyLocalHTTPServer: Socket error: ${addressString}:`, error);
    }));
  }

  #respondWithOptions(response) {
    response.writeHead(204, {
      "Allow": `${HTTP_METHOD_GET}, ${HTTP_METHOD_HEAD}, ${HTTP_METHOD_OPTIONS}`
    });
    return response.end();
  }

  #respondWithRedirect(response, newURL) {
    // console.log(`TinyLocalHTTPServer: Responding with redirect: ${newURL}`);
    response.writeHead(301, { "Location": String(newURL) });
    return response.end();
  }

  #respondWithError(response, errorKey, additionalMessage) {
    if (! errorKey) {
      console.warn("TinyLocalHTTPServer: respondWithError() called with no error key");
      errorKey = ERROR_UNKNOWN;
    } else if (! ERROR_RESPONSES.has(errorKey)) {
      console.warn(`TinyLocalHTTPServer: respondWithError() called with invalid error key: ${errorKey}`);
      errorKey = ERROR_UNKNOWN;
    }
    const [status, message] = ERROR_RESPONSES.get(errorKey);
    const messageBuffer = Buffer.from(`${status} ${HTTP_STATUS_CODES[status]}
${additionalMessage ? (message + "\n" + additionalMessage) : message}
${SERVER_NAME}
`, "utf-8");
    // console.log(`TinyLocalHTTPServer: Responding with error: ${errorKey}`);
    response.writeHead(status, {
      "Content-Type": "text/plain; charset=utf-8",
      "Content-Length": messageBuffer.length
    });
    response.write(messageBuffer);
    return response.end();
  }

  async #generateDirectoryEntry(dirPath, fileName) {
    const path = joinPath(dirPath, fileName);
    let stats;
    try {
      stats = await lstat(path);
    } catch (error) {
      console.warn(`TinyLocalHTTPServer: Failed to stat file: ${path}:`, error);
      // Continue with stats = undefined
    }
    try {
      let fileTypeIndicator;
      let fileSizeRaw;
      let fileSizeFormatted;
      let fileLastModified;
      if (stats) {
        fileTypeIndicator = (
          stats.isFile() ? FILE_TYPE_REGULAR
            : stats.isDirectory() ? FILE_TYPE_DIRECTORY
            : stats.isSymbolicLink() ? FILE_TYPE_SYMLINK
            : stats.isSocket() ? FILE_TYPE_SOCKET
            : stats.isPipe() ? FILE_TYPE_PIPE
            : stats.isBlockDevice() ? FILE_TYPE_DEVICE_BLOCK
            : stats.isCharacterDevice() ? FILE_TYPE_DEVICE_CHAR
            : FILE_TYPE_UNKNOWN
        );
        fileSizeRaw = `${stats.size} bytes`;
        fileSizeFormatted = formatFileSize(stats.size);
        fileLastModified = formatDateTime(stats.mtime);
      } else {
        fileTypeIndicator = FILE_TYPE_UNKNOWN;
        fileSizeRaw = "unknown size";
        fileSizeFormatted = "??????";
        fileLastModified = "????-??-?? ??:??:??";
      }
      const href = (encodeURIComponent(fileName) + (stats.isDirectory() ? "/" : ""));
      const displayName = (sanitiseForHTML(fileName) + (stats.isDirectory() ? "/" : ""));
      return (`<tr><td class="${CSS_CLASS_FILE_TYPE}" title="${FILE_TYPE_NAMES.get(fileTypeIndicator)}">${fileTypeIndicator}</td><td class="${CSS_CLASS_FILE_SIZE}" title="${fileSizeRaw}">${fileSizeFormatted}</td><td class="${CSS_CLASS_FILE_LAST_MODIFIED}">${fileLastModified}</td><td class="${CSS_CLASS_FILE_NAME}"><a href="${href}">${displayName}</a></td></tr>`);
    } catch (error) {
      console.warn(`TinyLocalHTTPServer: Failed to generate directory entry: ${path}:`, error);
      return `<!-- Failed to generate directory entry for ${sanitiseForHTML(path)} -->`;
    }
  }

  async #respondWithDirectory(request, response, dirPath) {
    // console.log(`TinyLocalHTTPServer: Responding with directory: ${dirPath}`);
    const dirTitle = sanitiseForHTML((new URL(request.url, this.rootURL)).pathname);
    const entries = [];

    let fileNames;
    try {
      fileNames = await readdir(dirPath);
    } catch (error) {
      if (error.code === "ENOENT") return this.#respondWithError(response, ERROR_FILE_NOT_FOUND, dirPath);
      return this.#respondWithError(response, ERROR_FILESYSTEM, String(error));
    }

    // Check whether the directory has an index file
    const maybeIndexFilePath = joinPath(dirPath, INDEX_FILE_NAME);
    let maybeIndexFileStat;
    try {
      maybeIndexFileStat = await stat(maybeIndexFilePath);
    } catch (error) {
      // Ignore any errors in the `stat()` call for the potentially non‐existent index file
      void error;
    }
    if (maybeIndexFileStat) return this.#respondWithFile(request, response, maybeIndexFilePath);

    for (const name of [".", ".."].concat(fileNames)) {
      entries.push(await this.#generateDirectoryEntry(dirPath, name));
    }
    const responseBody = Buffer.from(`<!DOCTYPE html>
<html lang="en">
<head><title>${dirTitle}</title></head>
<body style="font-family: monospace;">
<h1>${dirTitle}</h1>
<table>
<thead><tr><th scope=\"col\">Type</th><th scope=\"col\">Size</th><th scope=\"col\">Last modified</th><th>Name</th></tr></thead>
<tbody>
${entries.join("\n")}
</tbody>
</table>
</body>
</html>
`, "utf-8");
    response.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Length": responseBody.length
    });
    response.write(responseBody);
    return response.end();
  }

  async #respondWithFile(request, response, filePath) {
    // console.log(`TinyLocalHTTPServer: Responding with file: ${filePath}`);
    let expectDirectory;
    if (filePath.at(-1) === "/") {
      expectDirectory = true;
      filePath = filePath.slice(0, -1);
    } else {
      expectDirectory = false;
    }
    let fileStat;
    try {
      fileStat = await stat(filePath);
    } catch (error) {
      if (error.code === "ENOENT") {
        return this.#respondWithError(response, ERROR_FILE_NOT_FOUND, filePath);
      }
      return this.#respondWithError(response, ERROR_FILESYSTEM, String(error));
    }
    if (fileStat.isDirectory()) {
      if (expectDirectory) {
        return this.#respondWithDirectory(request, response, filePath);
      }
      return this.#respondWithRedirect(response, new URL((`${filePath}/`), this.rootURL));
    }
    if (! fileStat.isFile()) return this.#respondWithError(response, ERROR_FILE_TYPE, `The requested path was: ${filePath}`);
    const fileName = filePath.split("/").slice(-1)[0];
    // Check the file extension.  If the file name starts with a dot, make sure we
    // don't treat the whole name as the extension.
    const fileExtension = ((fileName.indexOf(".") > 0) ? fileName.split(".").slice(-1)[0] : null);
    const contentType = FILE_EXTENSION_CONTENT_TYPES.get((fileExtension && FILE_EXTENSION_CONTENT_TYPES.has(fileExtension)) ? fileExtension : "");
    const fileData = await readFile(filePath);
    response.writeHead(200, {
      "Content-Type": contentType,
      "Content-Length": fileData.length
    });
    if (request.method !== "HEAD") response.write(fileData);
    return response.end();
  }

  #handleRequest(request, response) {
    // console.debug(`TinyLocalHTTPServer: Received ${request.method} request for ${request.url}`);
    response.setHeader("Server", SERVER_NAME);
    // Refuse anything that isn't a `GET`, `HEAD`, or `OPTIONS` request.
    if (request.method === HTTP_METHOD_OPTIONS) return this.#respondWithOptions(response);
    if ((request.method !== HTTP_METHOD_GET) && (request.method !== HTTP_METHOD_HEAD)) return this.#respondWithError(response, ERROR_BAD_METHOD, `The requested method was: ${request.method}`);
    try {
      // The `URL` constructor normalises `.` and `..` components in the path.
      const reqURL = new URL(request.url, this.rootURL);
      // Discard empty non‐terminal path components.
      const pathComponents = ((! reqURL.pathname) ? null : reqURL.pathname.split("/").filter((c, i, a) => ((c.length > 0) || (i === (a.length - 1)))));
      // Replace an empty terminal path component with `./${indexFileName}`.
      // if (Array.isArray(pathComponents) && ((pathComponents.length === 0) || (pathComponents.at(-1).length === 0))) pathComponents.splice(-1, 1, ".", INDEX_FILE_NAME);
      reqURL.pathname = pathComponents.join("/");
      // Try to serve the file or directory at the requested path.
      return this.#respondWithFile(request, response, ("." + decodeURI(reqURL.pathname)));
    } catch (internalError) {
      console.error("TinyLocalHTTPServer:", internalError);
      return this.#respondWithError(response, ERROR_INTERNAL, String(internalError));
    }
  }

  rootURL;

  #listenPort = undefined;
  #startPromise = null;
  #fulfilStartPromise = null;
  #rejectStartPromise = null;

  #stopPromise = null;
  #fulfilStopPromise = null;
  #rejectStopPromise = null;

  #startListeningHandler = this.#handleStartListening.bind(this);
  #startErrorHandler = this.#handleStartError.bind(this);
  #closeCallback = this.#handleStop.bind(this);

  #endStarting() {
    this.removeListener("listening", this.#startListeningHandler);
    this.removeListener("error", this.#startErrorHandler);
    this.#startPromise = null;
    this.#fulfilStartPromise = null;
    this.#rejectStartPromise = null;
  }

  #failStarting(error) {
    this.#rejectStartPromise(error);
    return this.#endStarting();
  }

  #endStopping() {
    this.#listenPort = undefined;
    this.#stopPromise = null;
    this.#fulfilStopPromise = null;
    this.#rejectStopPromise = null;
  }

  #failStopping(error) {
    this.#rejectStopPromise(error);
    return this.#endStopping();
  }

  #handleStartListening() {
    this.#listenPort = this.address().port;
    this.rootURL.port = this.#listenPort;
    this.#fulfilStartPromise();
    return this.#endStarting();
  }

  #handleStartError(error) {
    this.#rejectStartPromise(
      ((error.syscall === "listen") && (error.code === "EACCES"))
        ? new Error(`Permission denied when trying to listen on port ${this.#listenPort}.`, { cause: error })
        : error
    );
    return this.#endStarting;
  }

  #handleStop(maybeError) {
    if (maybeError) return this.#failStopping(maybeError);
    this.#fulfilStopPromise();
    return this.#endStopping();
  }

  start() {
    if (! this.#startPromise) {
      if (this.#stopPromise) {
        this.#failStopping(new Error("Server was restarted while waiting for it to stop."));
      }
      this.#listenPort = (this.rootURL.port ? Number(this.rootURL.port) : HTTP_DEFAULT_PORT);
      this.#startPromise = new Promise((fulfil, reject) => {
        this.#fulfilStartPromise = fulfil;
        this.#rejectStartPromise = reject;
      });
      this.listen(this.#listenPort, IPV6_ADDRESS);
      this.once("listening", this.#handleStartListening);
      this.once("error", this.#handleStartError);
    }
    return this.#startPromise;
  }

  stop() {
    if (! this.#stopPromise) {
      if (this.#startPromise) {
        this.#failStarting(new Error("Server was stopped while waiting for it to start."));
      }
      this.#stopPromise = new Promise((fulfil, reject) => {
        this.#fulfilStopPromise = fulfil;
        this.#rejectStopPromise = reject;
      });
      this.close(this.#closeCallback);
    }
    return this.#stopPromise;
  }

  constructor(options) {
    super(options);
    const port = (((options !== null) && (((typeof options) === "object") || ((typeof options) === "function")) && ("port" in options)) ? options.port : undefined);
    this.rootURL = new URL(`http://[${IPV6_ADDRESS}]${((port !== null) && (port !== undefined)) ? (":" + port) : ""}/`);
    this.on("connection", this.#handleConnection.bind(this));
    this.on("request", this.#handleRequest.bind(this));
  }

}
