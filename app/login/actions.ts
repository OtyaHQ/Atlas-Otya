"use server";

import { redirect } from "next/navigation";

// Fail closed for obsolete cached password-form submissions. Do not read credentials.
export async function signInAction() {
  redirect("/workspace/sign-in");
}
