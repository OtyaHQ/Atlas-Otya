import { readBrowserView, writeBrowserView } from "@/lib/server/browser-views";

export const dynamic = "force-dynamic";
export const GET = readBrowserView;

export const POST = writeBrowserView;
