import { Component, inject, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { BookSuggestion } from '../books/book.model';
import { BookService } from '../books/book.service';

@Component({
  imports: [ReactiveFormsModule],
  selector: 'app-book-search',
  styleUrl: './book-search.css',
  templateUrl: './book-search.html',
})
export class BookSearch {
  private fb = inject(FormBuilder);
  private bookService = inject(BookService);

  results = signal<BookSuggestion[]>([]);
  loading = signal(false);
  searched = signal(false);
  error = signal<string | null>(null);

  form = this.fb.nonNullable.group({
    query: ['', [Validators.required, Validators.maxLength(200)]],
  });

  search(): void {
    const query = this.form.getRawValue().query.trim();
    if (this.form.invalid || !query) {
      this.form.markAllAsTouched();
      return;
    }
    this.loading.set(true);
    this.error.set(null);
    this.bookService.search(query).subscribe({
      next: results => {
        this.results.set(results);
        this.searched.set(true);
        this.loading.set(false);
      },
      error: () => {
        this.results.set([]);
        this.error.set('Search failed. Please try again.');
        this.loading.set(false);
      },
    });
  }
}
