/** Which projects came from an archive. */

import { z } from "zod";
import { recordCollection } from "@/lib/storage/recordCollection";
import { originSchema, type Origin } from "./format";

const projectImportSchema = z.object({ project_id: z.string(), imported_at: z.string(), origins: z.array(originSchema).min(1) });
type ProjectImport = z.infer<typeof projectImportSchema>;

const imports = recordCollection<ProjectImport>({
  dir: ["projects", "imports"],
  table: "ap_project_imports",
  dataColumn: "import_data",
  key: ["project_id"],
  schema: projectImportSchema,
  orderBy: "imported_at",
  columns: (i) => ({ project_id: i.project_id, imported_at: i.imported_at }),
});

/** Where the project's records came from, oldest first. Empty for a project that was made here. */
export const projectOrigins = async (projectId: string): Promise<Origin[]> => (await imports.get({ project_id: projectId }))?.origins ?? [];
export const saveProjectOrigins = (projectId: string, origins: Origin[]) =>
  imports.save({ project_id: projectId, imported_at: origins.at(-1)!.imported_at, origins });
export const deleteProjectOrigins = (projectId: string) => imports.removeWhere({ project_id: projectId });
