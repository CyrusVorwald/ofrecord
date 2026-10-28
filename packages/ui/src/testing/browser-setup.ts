/// <reference types="vite/client" />
import "../styles/globals.css";
import { afterEach } from "vitest";
import { unmountAll } from "./render.tsx";

afterEach(unmountAll);
