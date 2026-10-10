import type { NextRequest } from "next/server";
import { trashResponse } from "../../../_lib/draftTrash";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  return trashResponse(req.nextUrl.pathname, true);
}
