import { notFound, redirect } from 'next/navigation';
import { authenticateUser } from '@/lib/auth-utils';
import { DocsLoader } from '@/lib/docs/loader';
import { DocsLayout } from '@/components/docs/DocsLayout';

interface PageProps {
  params: {
    slug: string[];
  };
}

// Internal docs need sign-in, checked on every request: this page used to be
// pre-rendered for every internal doc (generateStaticParams) with the sign-in
// check commented out "for testing", so anyone could read them.
export const dynamic = 'force-dynamic';

export default async function InternalDocPage({ params }: PageProps) {
  const slug = params.slug.join('/');

  const auth = await authenticateUser();
  if ('error' in auth) {
    redirect(`/login?returnTo=${encodeURIComponent(`/docs/internal/${slug}`)}`);
  }
  
  try {
    // Don't filter by visibility - show both internal and public docs
    // (public docs are also accessible in the internal docs area)
    const doc = await DocsLoader.getDocBySlug(slug);
    
    if (!doc) {
      notFound();
    }

    return (
      <DocsLayout
        doc={doc}
        visibility="internal"
      />
    );
  } catch (error) {
    console.error('Error loading internal doc:', error);
    notFound();
  }
}

export async function generateMetadata({ params }: { params: { slug: string[] } }) {
  const slug = params.slug.join('/');

  // Titles and summaries of internal docs are internal too.
  if ('error' in (await authenticateUser())) {
    return { title: 'Kanvaro Internal Documentation' };
  }
  
  try {
    // Don't filter by visibility - show both internal and public docs
    const doc = await DocsLoader.getDocBySlug(slug);
    
    if (!doc) {
      return {
        title: 'Internal Documentation Not Found',
        description: 'The requested internal documentation page could not be found.'
      };
    }

    return {
      title: `${doc.title} - Kanvaro Internal Documentation`,
      description: doc.summary,
      openGraph: {
        title: doc.title,
        description: doc.summary,
        type: 'article',
        publishedTime: doc.updated,
      },
    };
  } catch (error) {
    return {
      title: 'Internal Documentation Error',
      description: 'An error occurred while loading the internal documentation.'
    };
  }
}
