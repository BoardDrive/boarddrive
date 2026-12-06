import { connection } from "next/server";

export async function GET() {
  // A health check must answer at request time. With Cache Components a GET
  // handler that reads no request data is prerendered at build, and this one
  // would then report the build's health, forever.
  await connection();
  return Response.json({ ok: true });
}
