import Link from "next/link";
import { RJInterviewLogo } from "@/components/ui/rj-interview-logo";

export default function RootPage() {
  return (
    <main className="mx-auto flex min-h-screen max-w-3xl flex-col items-center justify-center gap-6 px-6 text-center">
      <RJInterviewLogo size={64} />
      <h1 className="font-heading text-4xl font-bold">RJ Interview</h1>
      <p className="text-lg text-muted-foreground">
        Create structured AI interviews with voice, chat, and video.
      </p>
      <nav className="flex flex-wrap justify-center gap-6">
        <Link href="/dashboard" className="font-semibold underline">Open dashboard</Link>
        <Link href="/login" className="underline">Sign in</Link>
        <Link href="/docs" className="underline">Documentation</Link>
      </nav>
    </main>
  );
}
