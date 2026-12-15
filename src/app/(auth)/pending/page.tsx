import Link from 'next/link';
import { Alert, Card, CardBody } from '@/components/ui';

export default function PendingPage() {
  return (
    <Card><CardBody className="space-y-4">
      <Alert tone="amber" title="Your account is awaiting approval">
        An administrator needs to approve your access and assign you to a plant.
        Until then you cannot record or view any entries.
      </Alert>
      <p className="text-center text-sm">
        <Link href="/login" className="underline">Back to sign in</Link>
      </p>
    </CardBody></Card>
  );
}
