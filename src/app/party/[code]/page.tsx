import { WatchPartyApp } from "@/components/WatchPartyApp";

interface PartyCodePageProps {
  params: Promise<{ code: string }>;
  searchParams: Promise<{ server?: string }>;
}

export default async function PartyCodePage({ params, searchParams }: PartyCodePageProps) {
  const { code } = await params;
  const query = await searchParams;
  return <WatchPartyApp initialCode={code} serverOverride={query.server} />;
}
