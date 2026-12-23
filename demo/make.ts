// Writes demo/index.html: the built card with an invented flat and a fake Home Assistant.
import { readFileSync, writeFileSync } from "node:fs";
import { page } from "../test/page.ts";
import { flat } from "./flat.ts";
writeFileSync(new URL("index.html", import.meta.url), page(readFileSync(new URL("../dist/valetudo-interactive-map-card.js", import.meta.url), "utf8"), flat));
