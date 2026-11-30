import { AppModule } from './app.module';
import { config } from './config';
import { bootstrapService } from './platform/bootstrap';

bootstrapService(AppModule, config());
