// app/page.tsx
import { redirect } from 'next/navigation';

export default async function Page({
  searchParams,
}: {
  searchParams: { [key: string]: string | string[] | undefined };
}) {
  const shop = searchParams.shop;

  // If the user lands here with a 'shop' parameter, 
  // they are likely starting the installation flow.
  if (shop && typeof shop === 'string') {
    // Redirect them to your Auth initiation route
    redirect(`/api/shopify/auth?shop=${shop}`);
  }

  // If no shop parameter, render your standard dashboard
  return (
    <main style={{ padding: '2rem' }}>
      <h1>App Dashboard</h1>
      <p>App is connected and operational.</p>
    </main>
  );
}
