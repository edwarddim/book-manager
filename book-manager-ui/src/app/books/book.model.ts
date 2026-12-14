// DAO
export interface Book {
  id: number;
  title: string;
  author: string;
  pages: number;
  finished: boolean;
}

// DTO
export interface CreateBookRequest {
  title: string;
  author: string;
  pages: number;
}

// Result from GET /api/books/search (mapped from Google Books API)
export interface BookSuggestion {
  googleId: string;
  title: string;
  author: string;
  pages: number | null;
  thumbnailUrl: string | null;
}
