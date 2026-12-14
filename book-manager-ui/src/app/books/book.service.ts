import { HttpClient, HttpParams } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { Book, BookSuggestion, CreateBookRequest } from './book.model';

@Injectable({ providedIn: 'root' })
export class BookService {
  private http = inject(HttpClient);
  private baseUrl = '/api/books';

  getAll(): Observable<Book[]> {
    return this.http.get<Book[]>(this.baseUrl);
  }

  create(request: CreateBookRequest): Observable<Book> {
    return this.http.post<Book>(this.baseUrl, request);
  }

  finish(id: number): Observable<Book> {
    return this.http.patch<Book>(`${this.baseUrl}/${id}/finish`, {});
  }

  delete(id: number): Observable<void> {
    return this.http.delete<void>(`${this.baseUrl}/${id}`);
  }

  search(query: string): Observable<BookSuggestion[]> {
    const params = new HttpParams().set('q', query);
    return this.http.get<BookSuggestion[]>(`${this.baseUrl}/search`, { params });
  }
}