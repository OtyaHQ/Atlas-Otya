import { redirect } from "next/navigation";

// Legacy Atlas password entry is retired; OID handles staff authentication.
export default function LoginPage() {
  redirect("/workspace/sign-in");
}
