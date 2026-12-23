import { createServer } from "node:http";
import "zod";

createServer((req, res) => res.writeHead(req.url === "/healthz" ? 200 : 401).end()).listen(3001);
