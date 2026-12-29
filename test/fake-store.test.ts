import { FakeStore } from '../src/worker/fake-store';
import { storeSuite } from './store-suite';

storeSuite('the fake store', () => new FakeStore());
