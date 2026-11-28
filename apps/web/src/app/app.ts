import { httpResource } from '@angular/common/http';
import { Component } from '@angular/core';
import { RouterOutlet } from '@angular/router';

/** Shape of GET /api/v1/meta. Replaced by Hono RPC types once the UI grows (milestone M4). */
interface ApiMeta {
  name: string;
  version: string;
}

@Component({
  imports: [RouterOutlet],
  selector: 'app-root',
  styleUrl: './app.css',
  templateUrl: './app.html',
})
export class App {
  protected readonly meta = httpResource<ApiMeta>(() => '/api/v1/meta');
}
