require("dotenv").config();
require("./modules/sentry");
const express = require("express");
const http = require("http");
const app = express();
const Keyv = require("keyv");
const KeyvGzip = require("@keyv/compress-gzip");
const KeyvPostgres = require("./modules/resilient-postgres-store");
const endpoints = new Map();
const fs = require("fs");
// const { exec } = require("child_process"); // only used by the self-restart git-pull loop below, disabled for container deploys
const path = require("path");
const { randomUUID } = require("crypto");
const { createProxyMiddleware } = require("http-proxy-middleware");
const Sentry = require("@sentry/node");
const expressStatus = require("express-status-monitor");
const server = http.createServer(app);

const io = require("socket.io")(server, {
  cors: { origin: "*" },
});
app.use(require("morgan")("dev"));
app.use(express.json({ limit: "550mb" }));
app.use(express.urlencoded({ extended: true }));
// app.use(require('helmet')())
app.use(require("cors")({ origin: "*" }));
// Slack API proxy - requires authentication to prevent abuse
const { requireBearer } = require("./modules/auth");
app.use(
  "/api/slack",
  requireBearer("SLACK_PROXY_KEY"),
  createProxyMiddleware({
    target: "https://slack.com/api",
    changeOrigin: true,
  }),
);
const cmds = new Map();
const generatedChecks = [];
// app.set('view engine', 'ejs')
// app.set('views', path.join(__dirname, 'views'))
app.get("/", (req, res) => {
  // res.render('index', { title: 'Hey', message: 'Hello there!'})
  res.json({ message: "Hello, world!", status: 200 });
});
for (const file of fs.readdirSync(path.join(__dirname, "endpoints"))) {
  let endpoint;
  const name = file.split(".")[0];

  try {
    endpoint = require(path.join(__dirname, "endpoints", file));
    console.log(`[${file}] Endpoint ${name} loaded successfully`);
  } catch (err) {
    console.error(`[${file}] Error loading endpoint ${name}: ${err.message}`);
    continue;
  }

  const postgresStore = new KeyvPostgres({
    uri:
      process.env.DB_SQL_URI || process.env.DATABASE_URL || process.env.DB_URI,
    table: name.replace(/-/g, "_"),
  });
  const db = new Keyv({ store: postgresStore, namespace: name });
  db.on("error", (err) => console.error(`[${name}] Connection error: ${err}`));
  endpoint.db = db;
  const router = express();
  router.on("mount", () => {
    console.log(`[${file}] Endpoint ${name} mounted on /api/${name}`);
  });
  router.use((req, res, next) => {
    res.setHeader("X-Endpoint-Name", name);
    next();
  });
  // router.use()
  // run NON-async setup
  try {
    endpoint(router, db);
    if (endpoint.socket_handle) {
      cmds.set(name, endpoint);
    }
  } catch (e) {}
  endpoints.set(name, {
    db,
    name,
    router,
    endpoint,
  });
  generatedChecks.push({
    protocol: "https",
    host: "api.saahild.com",
    path: `/api/${name}/healthcheck`,
    port: "443",
  });
  app.use(`/api/${name}`, router);
}
app.get(
  "/status",
  expressStatus({
    title: "API status",
    websocket: io,
    healthChecks: generatedChecks,
  }),
);

// The error handler must be registered before any other error middleware and after all controllers
Sentry.setupExpressErrorHandler(app);

app.use((req, res, next) => {
  res.status(404).send({
    status: 404,
    error: "Not found",
  });
});
app.use((err, req, res, next) => {
  console.error(err.stack);
  res.status(500).send({
    status: 500,
    error: "Internal server error",
  });
});
// Socket.io authentication middleware
const { safeEqual } = require("./modules/auth");
io.use((socket, next) => {
  const token = socket.handshake.auth?.token;
  const expectedToken = process.env.SOCKET_AUTH_TOKEN;
  if (!expectedToken) {
    console.error("[socket] Missing SOCKET_AUTH_TOKEN environment variable");
    return next(new Error("Server misconfigured"));
  }
  if (!token || !safeEqual(token, expectedToken)) {
    return next(new Error("Unauthorized"));
  }
  next();
});

io.on("connection", (socket) => {
  console.log(`Connection made to socket`);
  const id = randomUUID().toString();
  let connectedInTime = false;
  socket.emit(
    "route_query",
    JSON.stringify({ request: "route", respond: "route_response_" + id }),
  );
  socket.on("route_response_" + id, (route) => {
    if (route && cmds.get(route)) {
      connectedInTime = true;
      socket.emit("routed");
      cmds.get(route).socket_handle(socket, io, cmds.get(route).db);
    } else {
      socket.emit("route_unkown");
      socket.disconnect();
    }
  });
  setTimeout(() => {
    if (!connectedInTime) {
      socket.emit("route_timeout");
      socket.disconnect();
    }
    // 5 secs
  }, 35_000);
});
const port =
  process.env.PORT ||
  process.env.DEFAULT_PORT ||
  process.env.SERVER_PORT ||
  3000;
server.listen(port, () => {
  console.log(`Server listening on port ::${port}`);
  // Self-restart-on-git-pull loop disabled: containerized deploys (Coolify) rebuild
  // and restart the whole container on redeploy, and the image has no .git/credentials
  // to pull with. Redeploys should be triggered via Coolify's webhook/polling instead.
  // setInterval(() => {
  //   exec(`git pull -v`, (error, stdout) => {
  //     let response = error || stdout;
  //     if (!error) {
  //       if (!response.includes("Already up to date.")) {
  //         // client.channels.cache
  //         // .get("898041843902742548")
  //         // .send(`<t:${Date.now().toString().slice(0, -3)}:f> Automatic update from GitHub, pulling files.\n\`\`\`${cap(response, 1900)}\`\`\``);
  //         console.log(response);
  //         setTimeout(() => {
  //           process.exit();
  //         }, 1000);
  //       }
  //     }
  //   });
  // }, 30000);
});
// watch for new git files

// setInterval(() => {
//   exec(`git pull`, (error, stdout) => {
//     let response = error || stdout;
//     if (!error) {
//       if (!response.includes("Already up to date.")) {
//         console.log(`New git stuff wowie`);
//         console.log(response);
//         // client.channels.cache
//         //     .get("898041843902742548")
//         //     .send(`<t:${Date.now().toString().slice(0, -3)}:f> Automatic update from GitHub, pulling files.\n\`\`\`${cap(response, 1900)}\`\`\``);
//         setTimeout(() => {
//           process.exit();
//         }, 1000);
//       }
//     }
//   });
// }, 15000);
// check this later
process.on(`uncaughtException`, (e) => {
  Sentry.captureException(e);
});
process.on("unhandledRejection", (reason, promise) => {
  console.error("Unhandled Rejection at:", promise, "reason:", reason);
  Sentry.captureException(reason);
});
