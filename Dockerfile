FROM node:22-bookworm-slim AS react
WORKDIR /ui
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY index.html main.jsx style.css ./
RUN npm run build

FROM mcr.microsoft.com/dotnet/sdk:10.0 AS dotnet
WORKDIR /src
COPY BankLab.csproj ./
RUN dotnet restore
COPY Program.cs SqlStore.cs PaymentWorker.cs ./
COPY --from=react /ui/dist ./wwwroot
RUN dotnet publish --no-restore -c Release -o /output

FROM mcr.microsoft.com/dotnet/aspnet:10.0
WORKDIR /app
COPY --from=dotnet /output/ ./
EXPOSE 8080
USER $APP_UID
ENTRYPOINT ["dotnet","BankLab.dll"]
