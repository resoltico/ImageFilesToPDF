import path from "node:path";
import { root } from "./repository.mjs";

export const artifactName = "Image-Files-to-PDF.jxa";
export const nodeArtifactName = "Image-Files-to-PDF.cjs";
export const nodeArtifactPath = path.join(root, "dist", nodeArtifactName);
export const artifactPath = path.join(root, "dist", artifactName);
export const manifestPath = path.join(root, "dist", "SHA256SUMS");
