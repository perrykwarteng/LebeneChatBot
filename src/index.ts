import express from "express";
import cors from "cors";
import { config } from "./config.js";
import chatRoutes from "./routes/chat.js";

const app = express();
app.use(
  cors({
    origin: "*",
    credentials: true,
  }),
);
app.use(express.json());
app.use("/api", chatRoutes);

app.get("/health", (_req, res) => res.json({ ok: true }));

app.listen(config.port, () =>
  console.log(`lebeneBot on http:localhost:${config.port}`),
);
