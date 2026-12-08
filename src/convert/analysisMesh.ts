/** Large scans are reduced before surface segmentation, which is the slow part of analysis. */
import type { MeshData } from "../core/types";
import { decimateQEM } from "../mesh/decimate";

export const ANALYSIS_TRIANGLES = 120_000;

export const forAnalysis = (mesh: MeshData): MeshData =>
  mesh.indices.length / 3 > ANALYSIS_TRIANGLES * 1.2 ? decimateQEM(mesh, { targetTriangles: ANALYSIS_TRIANGLES }) : mesh;
