import { test, expect } from '@playwright/test';
import path from 'path';

test.describe('CV Upload to Approval Pipeline', () => {
  test('Recruiter can upload a CV PDF and approve it in /app/approvals', async ({ page }) => {
    // 1. Sign in as Recruiter
    await page.goto('/api/auth/signin');
    await page.fill('input[name="email"]', 'recruiter@techstaffing.local');
    await page.fill('input[name="password"]', '1234');
    await page.click('button:has-text("Sign in with Local Development Login")');
    await expect(page).toHaveURL(/.*\/app/);

    // 2. Navigate to /app/upload and upload the test CV PDF
    await page.goto('/app/upload');
    const cvPath = path.resolve(process.cwd(), 'public/test-cvs/alex-kovac-cv.pdf');
    await page.setInputFiles('input[type="file"]', cvPath);

    await expect(page.locator('text=alex-kovac-cv.pdf')).toBeVisible();
    await page.click('button:has-text("Start AI Intake")');

    // 3. Wait for redirect to /app/approvals
    await expect(page).toHaveURL(/.*\/app\/approvals/, { timeout: 15000 });

    // 4. Verify the approval queue renders with APPROVE button and approve the candidate
    const approveBtn = page.locator('button:has-text("APPROVE")').first();
    await expect(approveBtn).toBeVisible({ timeout: 10000 });
    await approveBtn.click();

    // Undo toast appears, then submits after 3s
    await expect(page.locator('text=Approving candidate...')).toBeVisible();
    await expect(page.locator('text=Approving candidate...')).toBeHidden({ timeout: 10000 });
  });
});
