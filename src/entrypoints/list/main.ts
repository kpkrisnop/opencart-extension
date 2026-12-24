import { mountApp } from '@/ui/app';
import { listOfPage } from '@/ui/lists';
import { mountMoveNotes } from '@/ui/move';
import { mountUpdate } from '@/ui/update';

listOfPage().then((list) => mountApp(document.getElementById('root')!, { compact: false, list }));
mountMoveNotes();
mountUpdate();
