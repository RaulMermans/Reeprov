import { NextResponse } from "next/server";
import { apiErrorResponse, invalidRequest } from "@/lib/api/errors";
import { readBytes } from "@/lib/api/readBody";
import { authorizeRequest } from "@/lib/auth/accessControl";
import { getReportStore } from "@/lib/db/getStores";
import { runScanPipeline } from "@/lib/reports/runScanPipeline";
import { DIRECT_ZIP_UPLOAD_MAX_BYTES, DIRECT_ZIP_UPLOAD_MAX_MB } from "@/lib/zip/limits";
import { safeExtractZip, ZipExtractionError } from "@/lib/zip/safeExtractZip";

export async function POST(request: Request) {
  try {
    await authorizeRequest(request, { capability: "DASHBOARD_WRITE" });

    const contentType = request.headers.get("content-type") ?? "";
    if (!contentType.toLowerCase().includes("multipart/form-data")) {
      throw invalidRequest('Upload a ZIP file as multipart/form-data in the field named "zip".');
    }

    // Room for the multipart envelope around the largest archive.
    const upload = await readBytes(request, DIRECT_ZIP_UPLOAD_MAX_BYTES + 64 * 1024, invalidRequest(
      `Uploaded ZIP is too large for direct upload. Maximum size is ${DIRECT_ZIP_UPLOAD_MAX_MB} MB. Use GitHub repository scanning for larger repositories.`,
    ));
    let formData: FormData;
    try {
      formData = await new Response(upload, { headers: { "content-type": contentType } }).formData();
    } catch {
      throw invalidRequest('Upload a ZIP file as multipart/form-data in the field named "zip".');
    }

    const value = formData.get("zip");

    if (!(value instanceof File)) {
      throw invalidRequest('Upload a ZIP file in the multipart field named "zip".');
    }

    const filename = value.name || "upload.zip";
    if (!filename.toLowerCase().endsWith(".zip")) {
      throw invalidRequest("Uploaded file must have a .zip filename.");
    }

    if (value.size > DIRECT_ZIP_UPLOAD_MAX_BYTES) {
      throw invalidRequest(
        `Uploaded ZIP is too large for direct Vercel upload. Maximum size is ${DIRECT_ZIP_UPLOAD_MAX_MB} MB. Use GitHub repository scanning for larger repositories.`,
      );
    }

    const extracted = await safeExtractZip(await value.arrayBuffer());
    const report = await runScanPipeline({
      repoName: filename,
      files: extracted.files,
      scanSource: {
        type: "zip",
        label: filename,
        filename,
      },
      zipStats: extracted.zipStats,
      allowLlmAuditors: true,
    });

    // Persist the redacted report. Non-fatal on failure.
    const persistence = await getReportStore().saveReport(report);

    return NextResponse.json({
      ...report,
      _persistence: persistence,
    });
  } catch (error) {
    if (error instanceof ZipExtractionError) {
      return apiErrorResponse(invalidRequest(error.message));
    }

    return apiErrorResponse(error);
  }
}
