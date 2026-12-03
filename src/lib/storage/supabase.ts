import { createClient } from '@supabase/supabase-js';

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

const supabase = supabaseUrl && supabaseKey
  ? createClient(supabaseUrl, supabaseKey, {
      auth: {
        persistSession: false,
      }
    })
  : null;

/**
 * Deletes a document from the Supabase Storage bucket.
 * Replaces the AWS S3 implementation for the 100% Free Stack.
 */
export async function deleteDocumentFromSupabase(objectKey: string, bucketName: string = 'cv-uploads'): Promise<boolean> {
  if (!supabase || !objectKey || objectKey.startsWith('data:') || objectKey.startsWith('pdf;base64,')) {
    console.warn('[Supabase Storage] Skipping delete (storage not configured or inline data URL).');
    return true;
  }

  try {
    const { data, error } = await supabase.storage
      .from(bucketName)
      .remove([objectKey]);

    if (error) {
      throw error;
    }

    console.log(`[Supabase Storage] Successfully deleted ${objectKey} from ${bucketName}`);
    return true;
  } catch (error) {
    console.error(`[Supabase Storage Error] Failed to delete ${objectKey}:`, error);
    throw error;
  }
}
