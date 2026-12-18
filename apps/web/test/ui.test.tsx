import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { StageBadge, Money } from '../src/ui.js';

describe('money and status presentation', () => {
  it('formats whole shillings without trailing decimals', () => {
    render(<Money cents={1570000} />);
    expect(screen.getByText(/15,700/)).toBeInTheDocument();
  });

  it('renders an em dash for a missing amount instead of NaN', () => {
    render(<Money cents={null} />);
    expect(screen.getByText('—')).toBeInTheDocument();
  });

  it('labels a stage in words, never as a raw enum', () => {
    render(<StageBadge stage="awaiting_artwork" label="Artwork needed" />);
    expect(screen.getByText('Artwork needed')).toBeInTheDocument();
  });
});
