import Link from 'next/link';
import { Alert, Card, CardBody } from '@/components/ui';

export default function PendingPage() {
  return (
    <Card><CardBody className="space-y-4">
      <Alert tone="amber" title="Your account is not active">
        An administrator has suspended this account. Contact them to have it switched back on.
      </Alert>
      <p className="text-center text-sm">
        <Link href="/login" className="underline">Back to sign in</Link>
      </p>
    </CardBody></Card>
  );
}
