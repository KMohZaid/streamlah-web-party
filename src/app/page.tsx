import { WatchPartyApp } from "@/components/WatchPartyApp";

interface HomePageProps {
  searchParams: Promise<{ code?: string; server?: string; pack?: string }>;
}

export default async function HomePage({ searchParams }: HomePageProps) {
  const params = await searchParams;
  return (
    <WatchPartyApp
      initialCode={params.code}
      serverOverride={params.server}
      initialPackCode={params.pack}
    />
  );
}
