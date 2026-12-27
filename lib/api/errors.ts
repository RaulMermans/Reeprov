import { NextResponse } from "next/server";
import { AccessKeyError } from "@/lib/auth/requireAccessKey";
import { AccessControlError } from "@/lib/auth/accessControlError";
import { ApiError } from "./apiError";

export { ApiError };

export function apiErrorResponse(error: unknown) {
  const apiError = normalizeApiError(error);

  return NextResponse.json(
    {
      error: apiError.error,
      message: apiError.message,
      recoverable: apiError.recoverable,
      ...apiError.details,
    },
    { status: apiError.status },
  );
}

export function invalidRequest(message = "Invalid request body.") {
  return new ApiError(400, "invalid_request", message, true);
}

export function githubError(message = "GitHub API request failed.") {
  return new ApiError(502, "github_error", message, true);
}

export function normalizeApiError(error: unknown): ApiError {
  if (error instanceof ApiError) {
    return error;
  }

  if (error instanceof AccessControlError) {
    return new ApiError(error.status, error.code, error.message, true);
  }

  if (error instanceof AccessKeyError) {
    return new ApiError(error.status, error.error, error.message, error.recoverable);
  }

  if (isGitHubError(error)) {
    if (isRateLimitError(error)) {
      return new ApiError(
        429,
        "github_rate_limit",
        "GitHub rate limit reached. Try again after the limit resets.",
        true,
      );
    }

    if (error.status === 401 || error.status === 403) {
      return githubError("GitHub authentication failed. Check the server-side GITHUB_TOKEN.");
    }

    if (error.status === 404) {
      return new ApiError(
        404,
        "repo_not_found",
        "Repository was not found or the server token cannot access it.",
        true,
      );
    }

    return githubError("GitHub API request failed. Try again later or check repository access.");
  }

  if (isUnstorableText(error)) return unstorableText();

  console.error(error);
  return new ApiError(500, "unknown_error", "An unexpected error occurred.", false);
}

/** What PostgreSQL answers for a zero character or half a surrogate pair, in text and in JSON. */
export const isUnstorableText = (error: unknown): boolean =>
  typeof error === "object" && error !== null && ["22021", "22P05"].includes(String((error as { code?: unknown }).code));

export const unstorableText = () => invalidRequest("The request has a character that cannot be stored, such as U+0000.");

function isGitHubError(error: unknown): error is {
  status: number;
  message?: string;
  response?: { headers?: Record<string, string | undefined> };
} {
  return typeof error === "object" && error !== null && "status" in error;
}

function isRateLimitError(error: {
  status: number;
  message?: string;
  response?: { headers?: Record<string, string | undefined> };
}) {
  const remaining = error.response?.headers?.["x-ratelimit-remaining"];

  return (
    error.status === 429 ||
    (error.status === 403 && remaining === "0") ||
    /rate limit/i.test(error.message ?? "")
  );
}
